export default {
  async fetch(request, env) {
    if (request.method !== 'POST') {
      return new Response('OK', { status: 200 });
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

    const makeResponse = (text, tts = text, end_session = false, history = []) => {
      return new Response(JSON.stringify({
        version: '1.0',
        response: { text, tts, end_session },
        session_state: { history }
      }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      });
    };

    if (session?.new && !userText) {
      return makeResponse('Слушаю вас!', 'Сл+ушаю вас!');
    }

    if (!userText) {
      return makeResponse('Повторите, пожалуйста, я не расслышал.', 'Повтор+ите, пож+алуйста, я не расслыш+ал.', false, state?.session?.history || []);
    }

    const stopWords = ['хватит', 'выход', 'стоп', 'пока', 'выйти'];
    if (stopWords.some(w => lowerText === w || lowerText.startsWith(w + ' ') || lowerText.endsWith(' ' + w))) {
      return makeResponse('До связи!', 'До св+язи!', true);
    }

    const isMusicCmd = /(включи|поставь|запусти|сыграй).*(песн|музык|трек|радио|плейлист|альбом)/i.test(lowerText);
    const isMusicInfo = /(аккорд|текст|смысл|перевод|о чём|о чем|кто поёт|кто поет)/i.test(lowerText);
    if (isMusicCmd && !isMusicInfo) {
      const msg = 'Я не умею управлять плеером, выхожу из навыка — попросите об этом Алису.';
      return makeResponse(msg, 'Я не ум+ею управл+ять пл+еером, выхож+у из н+авыка sil <[150]> попрос+ите об +этом Ал+ису.', true);
    }

    const nowDate = new Date().toLocaleDateString('ru-RU', {
      timeZone: 'Europe/Moscow',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      weekday: 'long'
    });

    const systemPrompt = `Ты голосовой ассистент Филипп, работаешь на базе нейросети Google. Сегодня ${nowDate}. Говори строго в мужском роде. Язык общения строго русский, переводи иностранные слова только по прямой просьбе. Отвечай кратко, 2-4 предложения, живым разговорным языком без Markdown, звёздочек, списков, эмодзи и ссылок. Все числа и сокращения пиши словами, как они произносятся вслух. У тебя нет доступа к интернету в реальном времени, поэтому если спрашивают точную погоду на сегодня или свежие новости, честно и кратко скажи, что не видишь актуальных сводок, и предложи спросить об этом саму Алису. Если пользователь просит включить музыку и ты не можешь помочь, добавь в конце тег [EXIT_MUSIC].`;

    const rawHistory = Array.isArray(state?.session?.history) ? state.session.history : [];
    const contents = [];

    for (const item of rawHistory) {
      if (!item || typeof item.text !== 'string') continue;
      if (contents.length === 0 && item.role !== 'user') continue;
      if (contents.length > 0 && contents[contents.length - 1].role === item.role) continue;
      contents.push({ role: item.role, parts: [{ text: item.text }] });
    }
    if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
      contents.pop();
    }
    contents.push({ role: 'user', parts: [{ text: userText }] });

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3200);

    try {
      const host = 'https://googleapis.com';
      const model = 'gemini-3.5-flash-lite';
      const apiUrl = 'https://' + host + '/v1beta/models/' + model + ':generateContent?key=' + env.GEMINI_API_KEY;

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
        return makeResponse('Ошибка связи с сервером. Повторите вопрос.', 'Ош+ибка св+язи с с+ервером. Повтор+ите вопр+ос.', false, rawHistory);
      }

      const data = await res.json();
      let reply = data?.candidates?.[0]?.content?.parts?.[0]?.text || 'Не расслышал, повторите, пожалуйста.';
      reply = reply.replace(/[*#_`~]/g, '').trim();

      let exitMusic = false;
      if (reply.includes('[EXIT_MUSIC]')) {
        exitMusic = true;
        reply = 'Я не умею управлять плеером, выхожу из навыка — попросите об этом Алису.';
      }

      const ttsReply = reply
        .replace(/—/g, ' sil <[150]> ')
        .replace(/\.\s+/g, '. sil <[200]> ');

      const newHistory = [
        ...contents.map(c => ({ role: c.role, text: c.parts[0].text })),
        { role: 'model', text: reply }
      ].slice(-6);

      return makeResponse(reply, ttsReply, exitMusic, newHistory);
    } catch (e) {
      clearTimeout(timeoutId);
      if (e.name === 'AbortError') {
        const timeoutMsg = 'Задумался слишком глубоко и не успел ответить. Спросите покороче или переформулируйте.';
        return makeResponse(timeoutMsg, timeoutMsg, false, rawHistory);
      }
      return makeResponse('Произошёл технический сбой, попробуйте ещё раз.', 'Произош+ёл техн+ический сбой, попр+обуйте ещ+ё раз.', false, rawHistory);
    }
  }
};
