const cfg = require('./config');
// Post-call AI summary + sentiment from the transcript.
module.exports = async function summarize(transcript) {
  if (!cfg.gemini.key || !transcript?.length) return {};
  const text = transcript.map((t) => `${t.role}: ${t.text}`).join('\n').slice(0, 12000);
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${cfg.gemini.textModel}:generateContent?key=${cfg.gemini.key}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: 'Summarize this phone call in 2 short English sentences and give sentiment. Reply as JSON {"summary":"...","sentiment":"positive|neutral|negative"}.\n\n' + text }] }],
        generationConfig: { responseMimeType: 'application/json' },
      }),
    });
    const j = await r.json();
    return JSON.parse(j.candidates[0].content.parts[0].text);
  } catch (e) { return {}; }
};
