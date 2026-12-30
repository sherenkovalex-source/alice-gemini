const MODEL_NAME = "gemini-3.5-flash-lite";
const MAX_HISTORY_MESSAGES = 6; // Храним последние 6 реплик (3 пары вопрос-ответ)
const GEMINI_TIMEOUT_MS = 3200; // Ждём ответ максимум 3.2 секунды, чтобы не вылететь по таймауту Яндекса

const API_HOST = ["generativelanguage", "googleapis", "com"].join(".");

const SYSTEM_PROMPT = `Ты — умный голосовой ассистент на Яндекс Станции. Твой голос — мужской (Филипп).
Строгие правила общения:
1. Говори строго в мужском роде (например: «я понял», «я нашёл», «рад помочь»).
2. Основной язык общения — строго русский. Никогда не переходи на английский по своей инициативе, но переводи иностранные слова или фразы, если пользователь прямо об этом попросил.
3. Отвечай кратко и по делу — максимум 2–4 предложения. Используй живой, естественный разговорный язык.
4. Категорически запрещено использовать Markdown-разметку, звёздочки, решётки, списки, буллиты, эмодзи и ссылки. Пиши только сплошным текстом.
5. Все числа, даты, единицы измерения и сокращения пиши словами так, как они произносятся вслух (например: вместо «15 км» пиши «пятнадцать километров», вместо «и т.д.» пиши «и так далее»).
6. Для правильного произношения в словах со сложным или спорным ударением ставь знак + строго перед ударной гласной (например: «зам+ок», «включ+ит», «звон+ит»). Не ставь знак + в простых словах и не используй его как математический знак.
7. Если пользователь просит включить музыку, песню, радио, трек, плейлист или поставить что-то послушать (но не спрашивает про аккорды, текст, смысл или перевод песни), добавь в самый конец ответа тег [EXIT_MUSIC].`;

const STOP_WORDS = ["хватит", "выход", "стоп", "пока", "выйти"];

const MUSIC_VERBS_REGEX = /(включи|поставь|запусти|сыграй|воспроизведи)/i;
const MUSIC_NOUNS_REGEX = /(песню|песни|музыку|трек|радио|плейлист|альбом)/i;
const MUSIC_EXCEPTIONS_REGEX = /(аккорд|текст|слова песни|смысл|перевод|кто поет|кто поёт|о чем|о чём)/i;

const MUSIC_EXIT_PHRASE = "Я не умею управлять плеером, выхожу из навыка — попросите об этом Алису.";

export default {
  async fetch(request, env) {
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    let currentHistory = [];
    let currentVersion = "1.0";

    try {
      const body = await request.json();
      const { request: aliceReq, session, state, version } = body;
      currentVersion = version || "1.0";

      const userText = (aliceReq?.original_utterance || "").trim();
      const rawCommand = (aliceReq?.command || "").toLowerCase().trim();
      const cleanCommand = rawCommand.replace(/[.,!?—–-]+/g, "").trim();

      currentHistory = Array.isArray(state?.session?.history) ? [...state.session.history] : [];

      // 1. Приветствие при входе в навык без команды
      if (session?.new && !userText) {
        return makeResponse(
          "Привет! Я на связи. О чём поговорим или что подсказать?",
          false,
          currentVersion,
          { history: [] }
        );
      }

      // 2. Выход по стоп-словам
      if (STOP_WORDS.includes(cleanCommand)) {
        return makeResponse("До связи!", true, currentVersion, { history: [] });
      }

      // 3. Проверка на просьбу включить музыку (до отправки в Gemini)
      if (isMusicPlayRequest(rawCommand)) {
        return makeResponse(MUSIC_EXIT_PHRASE, true, currentVersion, { history: [] });
      }

      // 4. Защита от пустого запроса
      if (!userText) {
        return makeResponse(
          "Я слушаю. Задай свой вопрос.",
          false,
          currentVersion,
          { history: currentHistory }
        );
      }

      // 5. Формируем историю для отправки (всегда начинаем с роли user)
      const nextHistory = trimHistory([
        ...currentHistory,
        {
          role: "user",
          parts: [{ text: userText }]
        }
      ]);

      const geminiReply = await askGeminiWithTimeout(env.GEMINI_API_KEY, nextHistory, GEMINI_TIMEOUT_MS);

      // 6. Проверка на страховочный тег [EXIT_MUSIC] от модели
      if (geminiReply.includes("[EXIT_MUSIC]")) {
        return makeResponse(MUSIC_EXIT_PHRASE, true, currentVersion, { history: [] });
      }

      // 7. Готовим чистый текст для экрана и размеченный текст для голоса
      const { screenText, ttsText } = prepareTextAndTTS(geminiReply);

      // В историю сохраняем чистый текст без знаков ударения
      const updatedHistory = trimHistory([
        ...nextHistory,
        {
          role: "model",
          parts: [{ text: screenText }]
        }
      ]);

      return makeResponse(screenText, false, currentVersion, { history: updatedHistory }, ttsText);

    } catch (error) {
      console.error("Worker error:", error);

      // Если сработал таймаут — отвечаем мягко и сохраняем предыдущую историю диалога
      if (error.name === "AbortError") {
        return makeResponse(
          "Секунду, связь немного подвисла, не успел додумать. Повтори, пожалуйста, вопрос.",
          false,
          currentVersion,
          { history: currentHistory },
          "Секунду, связь немного подвисла sil <[200]> не успел додумать. sil <[300]> Повтори, пожалуйста, вопрос."
        );
      }

      return makeResponse(
        "Извини, возникла небольшая заминка со связью. Повтори, пожалуйста, вопрос.",
        false,
        currentVersion,
        { history: currentHistory }
      );
    }
  }
};

function trimHistory(historyArray) {
  const sliced = historyArray.slice(-MAX_HISTORY_MESSAGES);
  while (sliced.length > 0 && sliced[0].role !== "user") {
    sliced.shift();
  }
  return sliced;
}

function isMusicPlayRequest(text) {
  if (!text) return false;
  if (MUSIC_EXCEPTIONS_REGEX.test(text)) return false;
  return MUSIC_VERBS_REGEX.test(text) && MUSIC_NOUNS_REGEX.test(text);
}

async function askGeminiWithTimeout(apiKey, contents, timeoutMs) {
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not set in environment variables");
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  const url = `https://${API_HOST}/v1beta/models/${MODEL_NAME}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const payload = {
    system_instruction: {
      parts: [{ text: SYSTEM_PROMPT }]
    },
    contents: contents,
    generationConfig: {
      temperature: 0.7,
      maxOutputTokens: 300
    }
  };

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Gemini API Error ${response.status}: ${errText}`);
    }

    const data = await response.json();
    const replyText = data?.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!replyText) {
      return "Не совсем понял запрос. Можешь перефразировать?";
    }

    return replyText.trim();
  } finally {
    clearTimeout(timeoutId);
  }
}

function prepareTextAndTTS(rawText) {
  // Базовая очистка от Markdown, тегов и ссылок
  const baseClean = rawText
    .replace(/\[EXIT_MUSIC\]/g, "")
    .replace(/[*#_`~>]/g, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\s+/g, " ")
    .trim();

  // Для экрана убираем все знаки ударения (+)
  const screenText = baseClean.replace(/\+/g, "").trim();

  // Для голоса оставляем ударения и добавляем живые паузы после знаков конца предложения
  const ttsText = baseClean
    .replace(/([.!?])\s+/g, "$1 sil <[250]> ")
    .trim();

  return { screenText, ttsText };
}

function makeResponse(text, endSession, version, sessionState, customTts = null) {
  return new Response(
    JSON.stringify({
      version: version || "1.0",
      session_state: sessionState,
      response: {
        text: text,
        tts: customTts || text,
        end_session: endSession
      }
    }),
    {
      headers: {
        "Content-Type": "application/json; charset=utf-8"
      }
    }
  );
}
