import type { AppNotification, OrderRecord, RestaurantTable, TableSession } from '../types.ts';

export type SoundAlertKind = 'round' | 'ready' | 'bill' | 'payment' | 'call';

const SOUND_MUTE_STORAGE_KEY = 'dineflow_sound_muted_v1';

export function getSoundMuted(): boolean {
  try {
    return window.localStorage.getItem(SOUND_MUTE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setSoundMuted(muted: boolean): void {
  try {
    window.localStorage.setItem(SOUND_MUTE_STORAGE_KEY, muted ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export function playRealtimeAlertChime(kind: SoundAlertKind): void {
  if (getSoundMuted()) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  const patterns: Record<SoundAlertKind, { freq: number; dur: number; delay: number; type: OscillatorType }[]> = {
    round: [
      { freq: 660, dur: 0.11, delay: 0, type: 'triangle' },
      { freq: 880, dur: 0.16, delay: 0.12, type: 'triangle' },
    ],
    ready: [
      { freq: 784, dur: 0.12, delay: 0, type: 'sine' },
      { freq: 1046.5, dur: 0.18, delay: 0.13, type: 'sine' },
      { freq: 1318.5, dur: 0.22, delay: 0.27, type: 'sine' },
    ],
    bill: [
      { freq: 587.33, dur: 0.14, delay: 0, type: 'sine' },
      { freq: 880, dur: 0.22, delay: 0.15, type: 'sine' },
    ],
    payment: [
      { freq: 523.25, dur: 0.09, delay: 0, type: 'sine' },
      { freq: 659.25, dur: 0.09, delay: 0.09, type: 'sine' },
      { freq: 1046.5, dur: 0.2, delay: 0.18, type: 'sine' },
    ],
    call: [
      { freq: 740, dur: 0.12, delay: 0, type: 'square' },
      { freq: 740, dur: 0.12, delay: 0.18, type: 'square' },
    ],
  };

  const notes = patterns[kind] || patterns.round;
  const base = ctx.currentTime;
  for (const n of notes) {
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = n.type;
      osc.frequency.setValueAtTime(n.freq, base + n.delay);
      gain.gain.setValueAtTime(0.001, base + n.delay);
      gain.gain.exponentialRampToValueAtTime(0.11, base + n.delay + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, base + n.delay + n.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(base + n.delay);
      osc.stop(base + n.delay + n.dur + 0.02);
    } catch {
      // Audio playback before gesture is silently skipped
    }
  }
}

export function resolveChimeKindForNotification(notif: AppNotification): SoundAlertKind {
  switch (notif.eventType) {
    case 'FOOD_READY':
      return 'ready';
    case 'BILL_REQUESTED':
      return 'bill';
    case 'PAYMENT_COMPLETED':
    case 'PARTIAL_PAYMENT_COMPLETED':
    case 'SESSION_CLOSED':
      return 'payment';
    case 'WAITER_CALLED':
      return 'call';
    default:
      return 'round';
  }
}

export interface RealtimeWsHandlers {
  restaurantId: string;
  role: string;
  tableId?: string;
  onOrderCreated?: (order: OrderRecord) => void;
  onOrderUpdated?: (order: OrderRecord) => void;
  onSessionUpdated?: (session: TableSession) => void;
  onTableUpdated?: (table: RestaurantTable) => void;
  onNotification?: (notif: AppNotification) => void;
  onNotificationUpdated?: (notif: AppNotification) => void;
}

export function connectRealtimeWs(handlers: RealtimeWsHandlers): () => void {
  if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
    return () => {};
  }
  let closed = false;
  let ws: WebSocket | null = null;
  let retryTimer: number | null = null;
  let pingTimer: number | null = null;
  let attempt = 0;

  const open = () => {
    if (closed) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = new URLSearchParams({
      restaurantId: handlers.restaurantId,
      role: handlers.role,
      ...(handlers.tableId ? { tableId: handlers.tableId } : {}),
    });
    try {
      ws = new WebSocket(`${proto}//${window.location.host}/ws/realtime?${qs.toString()}`);
    } catch {
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      attempt = 0;
      if (pingTimer) window.clearInterval(pingTimer);
      pingTimer = window.setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 25_000);
    };

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(String(evt.data)) as { event?: string; data?: unknown };
        if (!msg.event) return;
        if (msg.event === 'order:created' && msg.data) {
          handlers.onOrderCreated?.(msg.data as OrderRecord);
        } else if (msg.event === 'order:updated' && msg.data) {
          handlers.onOrderUpdated?.(msg.data as OrderRecord);
        } else if (msg.event === 'session:updated' && msg.data) {
          handlers.onSessionUpdated?.(msg.data as TableSession);
        } else if (msg.event === 'table:updated' && msg.data) {
          handlers.onTableUpdated?.(msg.data as RestaurantTable);
        } else if (msg.event === 'notification' && msg.data) {
          handlers.onNotification?.(msg.data as AppNotification);
        } else if (msg.event === 'notification:updated' && msg.data) {
          handlers.onNotificationUpdated?.(msg.data as AppNotification);
        }
      } catch {
        // ignore malformed frames
      }
    };

    ws.onclose = () => {
      if (pingTimer) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
      if (!closed) scheduleReconnect();
    };

    ws.onerror = () => {
      try {
        ws?.close();
      } catch {}
    };
  };

  const scheduleReconnect = () => {
    if (closed) return;
    attempt += 1;
    const delay = Math.min(15_000, 1000 * Math.pow(1.6, Math.min(attempt, 6)));
    retryTimer = window.setTimeout(open, delay);
  };

  open();

  return () => {
    closed = true;
    if (retryTimer) window.clearTimeout(retryTimer);
    if (pingTimer) window.clearInterval(pingTimer);
    try {
      ws?.close();
    } catch {}
  };
}
