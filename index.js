export default {
  async fetch(request, env) {
    // 1. Проверка метода запроса от Яндекс Диалогов
    if (request.method !== 'POST') {
      return new Response('OK', { status: 200 });
    }

    if (!env.GEMINI_API_KEY) {
      return new Response(JSON.stringify({
        version: '1.0',
        response: {
          text: 'Не задан ключ API в настройках воркера.',
          tts: 'Не з+адан ключ эй пи +ай в настр+ойках в+оркера.',
          end_session: true
        }
      }), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return new Response('Bad Request', { status: 400 });
    }

    const { session, request: req, state } = body;
    const userText = (req?.original_utterance || '').trim();
    const lowerText = userText.toLowerCase();

    // Вспомогательная функция формирования ответа для Алисы
    const makeResponse = (text, tts = text, end_session = false, history = []) => {
      return new Response(JSON.stringify({
        version: '1.0',
        response: { text, tts, end_session },
        session_state: { history }
      }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      });
    };

    // 2. Приветствие при старте новой сессии без команды
    if (session?.new && !userText) {
      return makeResponse(
        'Привет! Я Филипп. О чём поговорим?',
        'Прив+ет! Я Фил+ипп. О ч+ём поговор+им?'
      );
    }

    // 3. Защита от пустой реплики внутри диалога
    if (!userText) {
      return makeResponse(
        'Я не расслышал, повторите, пожалуйста.',
        'Я не расслыш+ал, повтор+ите, пож+алуйста.',
        false,
        state?.session?.history || []
      );
    }

    // 4. Стоп-слова для выхода из навыка
    const stopWords = ['хватит', 'выход', 'стоп', 'пока', 'выйти', 'до свидания', 'закончить'];
    if (stopWords.some(w => lowerText === w || lowerText.startsWith(w + ' ') || lowerText.endsWith(' ' + w))) {
      return makeResponse('До связи!', 'До св+язи!', true);
    }

    // 5. Фильтр команд управления плеером (не срабатывает на новости, погоду и вопросы о песнях)
    const isMusicCmd = /(включи|поставь|запусти|сыграй).*(песн|музык|трек|радио|плейлист|альбом)/i.test(lowerText);
    const isMusicInfo = /(аккорд|текст|смысл|перевод|о чём|о чем|кто поёт|кто поет)/i.test(lowerText);
    if (isMusicCmd && !isMusicInfo) {
      const msg = 'Я не умею управлять плеером, выхожу из навыка — попросите об этом Алису.';
      return makeResponse(
        msg,
        'Я не ум+ею управл+ять пл+еером, выхож+у из н+авыка sil <[150]> попрос+ите об +этом Ал+ису.',
        true
      );
    }

    // 6. Актуальная дата с сервера (по Москве)
    const nowDate = new Date().toLocaleDateString('ru-RU', {
      timeZone: 'Europe/Moscow',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      weekday: 'long'
    });

    // 7. Системная инструкция для Филиппа
    const systemPrompt = [
      `Ты — голосовой ассистент Филипп, работаешь на базе нейросети Google (не называй себя ассистентом Яндекса или Алисой).`,
      `Сегодняшняя дата: ${nowDate}.`,
      `Всегда говори о себе строго в мужском роде.`,
      `Основной язык общения — русский. Используй иностранные слова только если пользователь сам просит перевод или объяснение.`,
      `Отвечай живым, естественным разговорным языком, без канцелярита и заумных фраз. Укладывайся в 2–4 коротких предложения.`,
      `Не заканчивай каждый ответ навязчивым вопросом вроде «Чем ещё я могу помочь?».`,
      `Строго запрещено использовать Markdown, звёздочки, решётки, списки, эмодзи, скобки и веб-ссылки.`,
      `Все числа, даты, проценты и сокращения пиши словами так, как они произносятся вслух (например, «две тысячи двадцать шестой год», «километров в час»).`,
      `У тебя нет доступа к интернету в реальном времени. Если спрашивают точную погоду на сегодня, курс валют или свежие новости, честно и коротко скажи, что не видишь актуальных сводок в реальном времени, и предложи спросить об этом саму Алису.`,
      `Если пользователь всё же просит включить музыку или радио, а ты не можешь это сделать, добавь в самом конце ответа тег [EXIT_MUSIC].`
    ].join(' ');

    // 8. Подготовка истории диалога (до 6 последних сообщений, строгое чередование user/model)
    const rawHistory = Array.isArray(state?.session?.history) ? state.session.history : [];
    const contents = [];

    for (const item of rawHistory) {
      if (!item || typeof item.text !== 'string' || !item.text.trim()) continue;
      if (contents.length === 0 && item.role !== 'user') continue;
      if (contents.length > 0 && contents[contents.length - 1].role === item.role) continue;
      contents.push({ role: item.role, parts: [{ text: item.text.trim() }] });
    }
    if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
      contents.pop();
    }
    contents.push({ role: 'user', parts: [{ text: userText }] });

    // 9. Запрос к Gemini с жёстким таймаутом 3,2 секунды (лимит Яндекса — 3,5–4 сек)
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3200);

    try {
      const sub = 'generativelanguage.';
      const dom = 'googleapis.com';
      const model = 'gemini-3.5-flash-lite';
      const apiUrl = 'https://' + sub + dom + '/v1beta/models/' + model + ':generateContent?key=' + env.GEMINI_API_KEY;

      const res = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          system_instruction: { parts: [{ text: systemPrompt }] },
          contents,
          generationConfig: {
            maxOutputTokens: 250,
            temperature: 0.7
          }
        })
      });
      clearTimeout(timeoutId);

      if (!res.ok) {
        return makeResponse(
          'Ошибка связи с сервером. Повторите вопрос.',
          'Ош+ибка св+язи с с+ервером. Повтор+ите вопр+ос.',
          false,
          rawHistory
        );
      }

      const data = await res.json();
      let reply = data?.candidates?.[0]?.content?.parts?.[0]?.text || 'Не расслышал, повторите, пожалуйста.';

      let exitMusic = false;
      if (reply.includes('[EXIT_MUSIC]')) {
        exitMusic = true;
        reply = 'Я не умею управлять плеером, выхожу из навыка — попросите об этом Алису.';
      }

      // 10. Очистка ответа от разметки, ссылок и лишних символов для голосового вывода
      reply = reply
        .replace(/\[EXIT_MUSIC\]/g, '')
        .replace(/https?:\/\/\S+/g, '')
        .replace(/[*#_`~>\[\]]/g, '')
        .replace(/\s+/g, ' ')
        .trim();

      if (!reply) {
        reply = 'Не совсем понял запрос, сформулируйте иначе.';
      }

      // 11. Формирование TTS с естественными паузами для синтезатора речи Яндекса
      const ttsReply = reply
        .replace(/\s—\s/g, ' sil <[150]> ')
        .replace(/:\s+/g, ': sil <[150]> ')
        .replace(/\.\s+/g, '. sil <[200]> ')
        .replace(/!\s+/g, '! sil <[200]> ')
        .replace(/\?\s+/g, '? sil <[200]> ');

      const newHistory = [
        ...contents.map(c => ({ role: c.role, text: c.parts[0].text })),
        { role: 'model', text: reply }
      ].slice(-6);

      return makeResponse(reply, ttsReply, exitMusic, newHistory);
    } catch (e) {
      clearTimeout(timeoutId);
      if (e.name === 'AbortError') {
        const timeoutMsg = 'Задумался слишком глубоко и не успел ответить. Спросите покороче или переформулируйте.';
        return makeResponse(
          timeoutMsg,
          'Зад+умался сл+ишком глубок+о и не усп+ел отв+етить. Спрос+ите покор+оче или переформул+ируйте.',
          false,
          rawHistory
        );
      }
      return makeResponse(
        'Произошёл технический сбой, попробуйте ещё раз.',
        'Произош+ёл техн+ический сбой, попр+обуйте ещ+ё раз.',
        false,
        rawHistory
      );
    }
  }
};
