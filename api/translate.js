import { getCorsHeaders, isDisallowedOrigin } from './_cors.js';
import { translateTextWithGoogle, batchTranslateWithGoogle } from './_translate.js';

export const config = {
  runtime: 'edge',
};

const MAX_BATCH_SIZE = 60;

/**
 * Dedicated API hook for Google Pre-Trained Translation.
 * Translates single text snippets (GET/POST `text`) or batches (POST `texts[]`)
 * into any target language using Google Cloud Translation API v2 with automatic
 * fallback to Google's pre-trained neural machine translation engine.
 */
export default async function handler(req) {
  const corsHeaders = getCorsHeaders(req, 'GET, POST, OPTIONS');

  if (isDisallowedOrigin(req)) {
    return new Response(JSON.stringify({ error: 'Origin not allowed' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json', ...corsHeaders },
    });
  }

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const url = new URL(req.url);
  let text = url.searchParams.get('text') || url.searchParams.get('q') || '';
  let texts = null;
  let target = url.searchParams.get('target') || url.searchParams.get('tl') || 'en';
  let source = url.searchParams.get('source') || url.searchParams.get('from') || url.searchParams.get('sl') || 'auto';

  if (req.method === 'POST') {
    try {
      const body = await req.json();
      if (Array.isArray(body.texts)) texts = body.texts;
      if (body.text) text = body.text;
      if (body.q) text = body.q;
      if (body.target) target = body.target;
      if (body.source) source = body.source;
      if (body.from) source = body.from;
      if (body.sl) source = body.sl;
    } catch {
      // Ignore JSON parse error, fall back to query params
    }
  }

  if (Array.isArray(texts)) {
    const batch = texts.slice(0, MAX_BATCH_SIZE).map((item) => (typeof item === 'string' ? item : ''));
    if (batch.every((item) => item.trim().length === 0)) {
      return new Response(JSON.stringify({ error: 'Missing texts entries' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', ...corsHeaders },
      });
    }

    try {
      const translations = await batchTranslateWithGoogle(batch, target, source);
      return new Response(
        JSON.stringify({
          translations,
          targetLanguage: target,
          sourceLanguage: source,
          provider: 'google-pretrained-translation-api',
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800',
            ...corsHeaders,
          },
        },
      );
    } catch (err) {
      return new Response(
        JSON.stringify({
          error: 'Batch translation failed',
          details: err.message,
        }),
        {
          status: 500,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        },
      );
    }
  }

  if (!text || typeof text !== 'string' || text.trim().length === 0) {
    return new Response(JSON.stringify({ error: 'Missing text parameter' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json', ...corsHeaders },
    });
  }

  try {
    const translatedText = await translateTextWithGoogle(text, target, source);
    return new Response(
      JSON.stringify({
        originalText: text,
        translatedText,
        targetLanguage: target,
        sourceLanguage: source,
        provider: 'google-pretrained-translation-api',
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800',
          ...corsHeaders,
        },
      },
    );
  } catch (err) {
    return new Response(
      JSON.stringify({
        error: 'Translation failed',
        details: err.message,
      }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json', ...corsHeaders },
      },
    );
  }
}
