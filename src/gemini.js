const WebSocket = require('ws');
const EventEmitter = require('events');
const cfg = require('./config');

const URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=';

class GeminiSession extends EventEmitter {
  constructor({ voice, systemPrompt, tools }) {
    super(); Object.assign(this, { voice, systemPrompt, tools }); this.ready = false;
  }
  connect() {
    return new Promise((resolve, reject) => {
      const ws = (this.ws = new WebSocket(URL + cfg.gemini.key));
      ws.on('open', () => ws.send(JSON.stringify({ setup: {
        model: 'models/' + cfg.gemini.liveModel,
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: this.voice || 'Aoede' } } } },
        systemInstruction: { parts: [{ text: this.systemPrompt }] },
        tools: [{ functionDeclarations: this.tools }],
        inputAudioTranscription: {}, outputAudioTranscription: {},
      } })));
      ws.on('message', (raw) => {
        let m; try { m = JSON.parse(raw.toString()); } catch { return; }
        if (m.setupComplete) {
          this.ready = true; resolve();
          // make the agent speak first
          ws.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: '[The call just connected. Greet the caller now.]' }] }], turnComplete: true } }));
        }
        const sc = m.serverContent;
        if (sc) {
          if (sc.interrupted) this.emit('interrupted');
          for (const p of sc.modelTurn?.parts || []) if (p.inlineData?.data) this.emit('audio', Buffer.from(p.inlineData.data, 'base64'));
          if (sc.inputTranscription?.text) this.emit('transcript', { role: 'customer', text: sc.inputTranscription.text });
          if (sc.outputTranscription?.text) this.emit('transcript', { role: 'agent', text: sc.outputTranscription.text });
        }
        if (m.toolCall?.functionCalls) this.emit('toolCall', m.toolCall.functionCalls);
      });
      ws.on('error', (e) => { this.emit('error', e); reject(e); });
      ws.on('close', () => { this.ready = false; this.emit('close'); });
    });
  }
  sendAudio(pcm16k) {
    if (this.ready && this.ws.readyState === 1)
      this.ws.send(JSON.stringify({ realtimeInput: { audio: { data: pcm16k.toString('base64'), mimeType: 'audio/pcm;rate=16000' } } }));
  }
  sendText(text) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true } }));
  }
  toolResponse(id, name, response) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ toolResponse: { functionResponses: [{ id, name, response }] } }));
  }
  close() { try { this.ws?.close(); } catch {} }
}
module.exports = GeminiSession;
