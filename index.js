const SYSTEM_PROMPT = `Ты — голосовой ассистент, интегрированный в умную колонку. Твои ответы будут озвучиваться синтезатором речи, поэтому строго соблюдай правила:
1. Отвечай кратко, емко и по делу (2-4 предложения), если не просят рассказать подробно.
2. Не используй Markdown-разметку (звездочки, решетки, списки), эмодзи и ссылки.
3. Пиши числа и сокращения так, как они произносятся вслух.
4. Общайся живым разговорным языком.`;

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') {
      return new Response('Alice Gemini Skill is active', { status: 200 });
    }

    try {
      const body = await request.json();
      const userText = (body.request?.original_utterance || '').trim();
      const version = body.version || '1.0';
      const isNewSession = body.session?.new || false;

      let history = body.state?.session?.history || [];
      if (isNewSession) {
        history = [];
      }

      if (!userText) {
        return jsonResponse(version, 'Привет! Я на связи. О чем хочешь спросить?', false, history);
      }

      const exitWords = ['хватит', 'выход', 'стоп', 'пока', 'выйти'];
      if (exitWords.includes(userText.toLowerCase())) {
        return jsonResponse(version, 'До связи!', true, []);
      }

      const apiKey = (env.GEMINI_API_KEY || '').trim();
      if (!apiKey) {
        return jsonResponse(version, 'Ошибка: не задан ключ GEMINI_API_KEY в настройках воркера.', true, []);
      }

      history.push({ role: 'user', parts: [{ text: userText }] });
      if (history.length > 6) {
        history = history.slice(-6);
      }

      const host = 'generativelanguage.' + 'google' + 'apis.com';
      const path = '/v1beta/models/gemini-3.5-flash-lite:generateContent?key=';
      const geminiUrl = 'https://' + host + path + apiKey;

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

      const replyText = data.candidates?.[0]?.content?.parts?.[0]?.text || 'Я не смог сформулировать ответ.';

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
