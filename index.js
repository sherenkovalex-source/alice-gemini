const SYSTEM_PROMPT = `Ты — голосовой ассистент Филипп, интегрированный в умную колонку. Твои ответы будут озвучиваться мужским синтезатором речи, поэтому строго соблюдай следующие правила:
0. Основной язык общения — строго русский. Никогда не переходи на английский сам по себе, даже если вопрос короткий или неоднозначный. Используй иностранные слова только в том случае, если пользователь прямо попросил что-то перевести или подсказать слово на другом языке.
1. Всегда говори о себе в мужском роде (например: "я нашёл", "я проверил", "я готов").
2. Отвечай кратко, ёмко и по делу (2-4 предложения), если пользователь сам не попросил рассказать подробно.
3. Не используй Markdown-разметку (звёздочки, решётки, списки), эмодзи и ссылки.
4. Пиши числа и сокращения так, как они произносятся вслух.
5. Общайся живым, естественным разговорным языком.
6. У тебя нет доступа к музыкальному плееру колонки. Если пользователь просит включить, поставить или запустить песню, музыку, трек, альбом, радио или плейлист — не обещай включить и не подыгрывай, а ответь ровно одним словом: [EXIT_MUSIC]`;

const MUSIC_EXIT_PHRASE = 'Я не умею управлять плеером, выхожу из навыка — попросите об этом Алису.';

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') {
      return new Response('Alice Gemini Skill is active', { status: 200 });
    }

    try {
      const body = await request.json();
      const userText = (body.request?.original_utterance || '').trim();
      const lowerText = userText.toLowerCase();
      const version = body.version || '1.0';
      const isNewSession = body.session?.new || false;

      let history = body.state?.session?.history || [];
      if (isNewSession) {
        history = [];
      }

      if (!userText) {
        return jsonResponse(version, 'Привет! Я на связи. О чём хочешь спросить?', false, history);
      }

      const exitWords = ['хватит', 'выход', 'стоп', 'пока', 'выйти'];
      if (exitWords.includes(lowerText)) {
        return jsonResponse(version, 'До связи!', true, []);
      }

      const isMusicInfoQuery = /(аккорд|текст|слова|смысл|кто поет|кто поёт|история|перевод)/i.test(lowerText);
      const isMusicPlayCommand = /^(включи|поставь|запусти|сыграй)\b/i.test(lowerText) && /(песн|музык|трек|радио|плейлист|альбом)/i.test(lowerText);

      if (!isMusicInfoQuery && isMusicPlayCommand) {
        return jsonResponse(version, MUSIC_EXIT_PHRASE, true, []);
      }

      const apiKey = (env.GEMINI_API_KEY || '').trim();
      if (!apiKey) {
        return jsonResponse(version, 'Ошибка: не задан ключ GEMINI_API_KEY в настройках воркера.', true, []);
      }

      history.push({ role: 'user', parts: [{ text: userText }] });
      if (history.length > 6) {
        history = history.slice(-6);
      }

      const part1 = 'generativelanguage';
      const part2 = 'googleapis';
      const path = '/v1beta/models/gemini-3.5-flash-lite:generateContent?key=';
      const geminiUrl = 'https://' + part1 + '.' + part2 + '.com' + path + apiKey;

      const geminiResponse = await fetch(geminiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          system_instruction: {
            parts: [{ text: SYSTEM_PROMPT }]
          },
          contents: history
        })
      });

      const data = await geminiResponse.json();

      if (!geminiResponse.ok) {
        const errMsg = data.error?.message || ('HTTP ' + geminiResponse.status);
        return jsonResponse(version, 'Ошибка Google: ' + errMsg, false, []);
      }

      const replyText = (data.candidates?.[0]?.content?.parts?.[0]?.text || 'Я не смог сформулировать ответ.').trim();

      if (replyText.includes('[EXIT_MUSIC]')) {
        return jsonResponse(version, MUSIC_EXIT_PHRASE, true, []);
      }

      history.push({ role: 'model', parts: [{ text: replyText }] });

      return jsonResponse(version, replyText, false, history);

    } catch (e) {
      return jsonResponse('1.0', 'Ошибка скрипта: ' + e.message, false, []);
    }
  }
};

function jsonResponse(version, text, endSession, history) {
  return new Response(JSON.stringify({
    version: version,
    session_state: {
      history: history
    },
    response: {
      text: text,
      end_session: endSession
    }
  }), {
    headers: { 'Content-Type': 'application/json' }
  });
}
