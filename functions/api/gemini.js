const DEFAULT_GEMINI_MODELS = [
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash-lite',
  'gemini-3.6-flash',
  'gemini-3-flash-preview',
  'gemini-3.8-flash',
  'gemini-4-hydrogen',
  'gemini-flash-latest'
];

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS
    }
  });
}

/**
 * Cloudflare Pages Function proxy for /api/gemini.
 * Keeps GEMINI_API_KEY exclusively in Cloudflare Pages Environment Variables.
 */
export async function onRequest(context) {
  const { request, env } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const apiKey = String(env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return jsonResponse({
      error: 'GEMINI_API_KEY belum dikonfigurasi di Environment Variables Cloudflare Pages.'
    }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Body JSON tidak valid.' }, 400);
  }

  const sanitizeParts = (arr) => {
    if (!Array.isArray(arr)) return null;
    const cleaned = [];
    for (const part of arr) {
      if (!part || typeof part !== 'object') continue;
      if (typeof part.text === 'string' && part.text.trim()) {
        cleaned.push({ text: part.text });
      } else if (
        part.inlineData &&
        typeof part.inlineData === 'object' &&
        typeof part.inlineData.data === 'string' &&
        /^(image\/(jpeg|png|webp)|application\/pdf)$/i.test(part.inlineData.mimeType || '')
      ) {
        cleaned.push({
          inlineData: {
            mimeType: part.inlineData.mimeType,
            data: part.inlineData.data
          }
        });
      }
    }
    return cleaned.length > 0 ? cleaned : null;
  };

  const requestParts = sanitizeParts(body && body.parts);
  const prompt = body && typeof body.prompt === 'string' ? body.prompt : '';
  if (!requestParts && !prompt.trim()) {
    return jsonResponse({ error: 'Prompt wajib diisi.' }, 400);
  }
  const finalParts = requestParts || [{ text: prompt }];

  const requestedModels = Array.isArray(body.models) && body.models.length > 0
    ? body.models.filter(m => typeof m === 'string' && /^[a-z0-9._-]+$/i.test(m))
    : DEFAULT_GEMINI_MODELS;

  const modelsToTry = requestedModels.length > 0 ? requestedModels : DEFAULT_GEMINI_MODELS;
  const generationConfig = body.generationConfig && typeof body.generationConfig === 'object'
    ? body.generationConfig
    : { temperature: 0.6, maxOutputTokens: 600 };

  let lastStatus = 502;
  let lastError = 'Semua model Gemini gagal merespons.';

  for (const model of modelsToTry) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const upstream = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: finalParts }],
          generationConfig
        })
      });

      if (upstream.status === 200) {
        const json = await upstream.json();
        const parts = json?.candidates?.[0]?.content?.parts || [];
        const text = parts.filter(p => !p.thought && p.text).map(p => p.text).join('').trim();
        if (text) {
          return jsonResponse({ text, model }, 200);
        }
      }

      lastStatus = upstream.status;
      lastError = await upstream.text();
    } catch (err) {
      lastError = err.message || 'Network error';
    }
  }

  return jsonResponse({
    error: 'Seluruh model Gemini sedang sibuk atau gagal diakses.',
    detail: String(lastError || '').slice(0, 300)
  }, lastStatus >= 400 ? lastStatus : 502);
}
