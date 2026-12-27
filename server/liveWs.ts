import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { LiveServerMessage, Modality, ThinkingLevel } from '@google/genai';
import { WebSocket, WebSocketServer } from 'ws';
import { getLiveClient } from './gemini.ts';

type LiveMode = 'voice' | 'translate' | 'transcribe';

interface RealtimeClient {
  ws: WebSocket;
  restaurantId: string;
  role: string;
  tableId?: string;
}

const realtimeClientsByRestaurant = new Map<string, Set<RealtimeClient>>();

export function broadcastRealtimeWsEvent(
  restaurantId: string,
  event: string,
  payload: unknown,
) {
  const clients = realtimeClientsByRestaurant.get(restaurantId);
  if (!clients || clients.size === 0) return;
  const serialized = JSON.stringify({ event, data: payload, ts: Date.now() });
  for (const client of clients) {
    if (client.ws.readyState !== WebSocket.OPEN) {
      clients.delete(client);
      continue;
    }
    try {
      client.ws.send(serialized);
    } catch {
      clients.delete(client);
    }
  }
}

function parseModeFromPath(pathname: string): LiveMode | null {
  if (pathname === '/ws/live-voice') return 'voice';
  if (pathname === '/ws/live-translate') return 'translate';
  if (pathname === '/ws/live-transcribe') return 'transcribe';
  return null;
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function mapThinkingLevel(raw: string | null): ThinkingLevel | undefined {
  switch ((raw || '').toLowerCase()) {
    case 'minimal':
      return ThinkingLevel.MINIMAL;
    case 'low':
      return ThinkingLevel.LOW;
    case 'medium':
      return ThinkingLevel.MEDIUM;
    case 'high':
      return ThinkingLevel.HIGH;
    default:
      return undefined;
  }
}

export function attachLiveAiWebSockets(httpServer: {
  on: (event: 'upgrade', listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void) => void;
}) {
  const wss = new WebSocketServer({ noServer: true });
  const realtimeWss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    try {
      const host = req.headers.host || 'localhost';
      const url = new URL(req.url || '/', `http://${host}`);
      if (url.pathname === '/ws/realtime') {
        realtimeWss.handleUpgrade(req, socket, head, (ws) => {
          const restaurantId = (url.searchParams.get('restaurantId') || 'rest-1').trim().slice(0, 128);
          const role = (url.searchParams.get('role') || 'all').trim().slice(0, 40);
          const tableId = (url.searchParams.get('tableId') || '').trim().slice(0, 128) || undefined;
          let set = realtimeClientsByRestaurant.get(restaurantId);
          if (!set) {
            set = new Set();
            realtimeClientsByRestaurant.set(restaurantId, set);
          }
          const entry: RealtimeClient = { ws, restaurantId, role, tableId };
          set.add(entry);
          sendJson(ws, { event: 'connected', data: { ok: true, restaurantId, role } });

          const cleanup = () => {
            set?.delete(entry);
          };
          ws.on('close', cleanup);
          ws.on('error', cleanup);
          ws.on('message', (raw) => {
            try {
              const msg = JSON.parse(raw.toString()) as { type?: string };
              if (msg.type === 'ping') sendJson(ws, { event: 'pong', data: { ts: Date.now() } });
            } catch {}
          });
        });
        return;
      }
      const mode = parseModeFromPath(url.pathname);
      if (!mode) {
        return; // Allow other upgrade handlers (if any) without hijacking
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        void handleLiveConnection(ws, mode, url.searchParams);
      });
    } catch {
      socket.destroy();
    }
  });
}

async function handleLiveConnection(
  clientWs: WebSocket,
  mode: LiveMode,
  params: URLSearchParams,
) {
  let session: Awaited<ReturnType<ReturnType<typeof getLiveClient>['live']['connect']>> | null = null;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    try {
      session?.close();
    } catch {}
    session = null;
  };

  clientWs.on('close', cleanup);
  clientWs.on('error', cleanup);

  try {
    const liveAi = getLiveClient();

    if (mode === 'voice') {
      const voiceName = (params.get('voice') || 'Zephyr').slice(0, 48);
      const thinkingLevel = mapThinkingLevel(params.get('thinking'));
      const restaurantName = (params.get('restaurantName') || 'DineFlow Restaurant').slice(0, 80);

      session = await liveAi.live.connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName } },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
          systemInstruction: `You are ${restaurantName}'s friendly real-time voice hospitality & operations assistant. Help guests or staff concisely and naturally. Keep spoken answers crisp and helpful.`,
        },
        callbacks: {
          onopen: () => sendJson(clientWs, { ready: true, mode: 'voice', model: 'gemini-4-live' }),
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            if (content?.inputTranscription?.text) {
              sendJson(clientWs, { inputTranscript: content.inputTranscription.text });
            }
            if (content?.outputTranscription?.text) {
              sendJson(clientWs, { outputTranscript: content.outputTranscription.text });
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                sendJson(clientWs, { audio: part.inlineData.data });
              }
            }
            if (content?.interrupted) {
              sendJson(clientWs, { interrupted: true });
            }
            if (content?.turnComplete) {
              sendJson(clientWs, { turnComplete: true });
            }
          },
          onerror: (err: unknown) => {
            const msg = err instanceof Error ? err.message : 'Live Voice connection error.';
            sendJson(clientWs, { error: msg });
          },
          onclose: () => {
            sendJson(clientWs, { closed: true });
            if (clientWs.readyState === WebSocket.OPEN) clientWs.close();
          },
        },
      });
    } else if (mode === 'translate') {
      const targetLanguageCode = (params.get('targetLang') || 'es').slice(0, 16);
      const voiceName = (params.get('voice') || '').trim().slice(0, 48);

      session = await liveAi.live.connect({
        model: 'gemini-4-live-translate',
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          translationConfig: {
            targetLanguageCode,
            echoTargetLanguage: false,
          },
          ...(voiceName
            ? {
                speechConfig: {
                  voiceConfig: { prebuiltVoiceConfig: { voiceName } },
                },
              }
            : {}),
        },
        callbacks: {
          onopen: () =>
            sendJson(clientWs, {
              ready: true,
              mode: 'translate',
              model: 'gemini-4-live-translate',
              targetLanguageCode,
            }),
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            if (content?.inputTranscription?.text) {
              sendJson(clientWs, { inputTranscript: content.inputTranscription.text });
            }
            if (content?.outputTranscription?.text) {
              sendJson(clientWs, { outputTranscript: content.outputTranscription.text });
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                sendJson(clientWs, { audio: part.inlineData.data });
              }
            }
            if (content?.interrupted) {
              sendJson(clientWs, { interrupted: true });
            }
          },
          onerror: (err: unknown) => {
            const msg = err instanceof Error ? err.message : 'Live Translate connection error.';
            sendJson(clientWs, { error: msg });
          },
          onclose: () => {
            sendJson(clientWs, { closed: true });
            if (clientWs.readyState === WebSocket.OPEN) clientWs.close();
          },
        },
      });
    } else {
      const lang = (params.get('lang') || '').trim().slice(0, 16);

      session = await liveAi.live.connect({
        model: 'gemini-3.5-transcribe-live',
        config: {
          responseModalities: [Modality.TEXT],
          inputAudioTranscription: {
            languageCodes: lang ? [lang] : [],
          },
        },
        callbacks: {
          onopen: () =>
            sendJson(clientWs, {
              ready: true,
              mode: 'transcribe',
              model: 'gemini-3.5-transcribe-live',
            }),
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            if (content?.interimInputTranscription?.text) {
              sendJson(clientWs, { interimTranscript: content.interimInputTranscription.text });
            }
            if (content?.inputTranscription?.text) {
              sendJson(clientWs, { transcript: content.inputTranscription.text });
            }
          },
          onerror: (err: unknown) => {
            const msg = err instanceof Error ? err.message : 'Live Transcribe connection error.';
            sendJson(clientWs, { error: msg });
          },
          onclose: () => {
            sendJson(clientWs, { closed: true });
            if (clientWs.readyState === WebSocket.OPEN) clientWs.close();
          },
        },
      });
    }

    if (closed) {
      cleanup();
      return;
    }

    // Send ready once connected in case onopen fired before await resolved
    sendJson(clientWs, { ready: true, mode });

    clientWs.on('message', (raw) => {
      if (!session || closed) return;
      try {
        const msg = JSON.parse(raw.toString()) as { audio?: string; text?: string };
        if (typeof msg.audio === 'string' && msg.audio.length > 0) {
          session.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
          });
        } else if (typeof msg.text === 'string' && msg.text.trim().length > 0 && mode === 'voice') {
          session.sendRealtimeInput({ text: msg.text.trim() });
        }
      } catch {
        // Ignore malformed client frames
      }
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to start Gemini Live session.';
    sendJson(clientWs, { error: msg });
    cleanup();
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.close();
    }
  }
}
