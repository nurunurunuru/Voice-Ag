// Turns a client's uploaded documents (docx / pdf / txt) into a brief the AI agent follows on calls.
const path = require('path');
const cfg = require('./config');

const clean = (t) => String(t || '').replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

async function gemini(parts) {
  if (!cfg.gemini.key) throw new Error('GEMINI_API_KEY is not set on the server');
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${cfg.gemini.textModel}:generateContent?key=${cfg.gemini.key}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts }] }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message || 'Gemini request failed');
  return (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
}

async function extractText(file) {
  const ext = path.extname(file.originalname).toLowerCase();
  let text = '';
  if (ext === '.docx') text = (await require('mammoth').extractRawText({ buffer: file.buffer })).value;
  else if (ext === '.pdf') {
    try { text = (await require('pdf-parse/lib/pdf-parse.js')(file.buffer)).text; } catch { /* fall through to AI reading */ }
    if (clean(text).length < 50) // scanned / image PDF: let Gemini read it
      text = await gemini([{ inline_data: { mime_type: 'application/pdf', data: file.buffer.toString('base64') } }, { text: 'Transcribe all the text in this document exactly. Return only the text.' }]);
  } else text = file.buffer.toString('utf8');
  return clean(text);
}

async function train(company, docs) {
  let body = docs.map((d) => `=== DOCUMENT: ${d.name} ===\n${d.text}`).join('\n\n');
  if (body.length > 180000) body = body.slice(0, 180000) + '\n[documents truncated]';
  const prompt = `You are preparing instructions for an AI phone agent that talks to customers of "${company}" (Bangladesh) on the phone.
Read the business documents below and write one clear brief the agent will follow on every call. Use these sections, in this order:
1. Business summary
2. Products / services and exact prices
3. Policies (delivery, return, payment, business hours, address)
4. Common customer questions with short answers
5. How to talk: greeting, tone, language, how to close the call
6. Order confirmation: what to read out, what to ask, how to handle change or cancel requests
7. When to transfer to a human, and to which department
8. Things the agent must never say or promise
Rules: keep every fact, number and price exactly as written; do NOT invent anything; if a section is not covered write "not provided"; write in the same language as the documents (Bangla stays Bangla); plain text, short lines, no more than 9000 characters.

${body}`;
  return clean(await gemini([{ text: prompt }])).slice(0, 14000);
}
module.exports = { extractText, train };
