/// <reference lib="webworker" />
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';

declare let self: ServiceWorkerGlobalScope;

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST || []);

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

interface StreamMetaMessage {
  kind?: 'meta';
  type?: 'meta';
  status: number;
  headers: Record<string, string>;
}

interface StreamChunkMessage {
  kind?: 'chunk';
  type?: 'chunk';
  data: ArrayBuffer;
}

interface StreamEndMessage {
  kind?: 'end';
  type?: 'end';
}

interface StreamErrorMessage {
  kind?: 'error';
  type?: 'error';
  message: string;
}

type BridgeMessage = StreamMetaMessage | StreamChunkMessage | StreamEndMessage | StreamErrorMessage;

async function handleTelegramStream(request: Request, fileId: number, forceDownload: boolean): Promise<Response> {
  const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const targetClient = allClients[0];
  if (!targetClient) {
    return new Response('ऐप टैब सक्रिय नहीं है। कृपया पेज रीफ़्रेश करें।', { status: 503 });
  }

  const rangeHeader = request.headers.get('range') || '';
  const channel = new MessageChannel();

  return new Promise<Response>((resolve) => {
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    let resolved = false;

    const timeoutId = self.setTimeout(() => {
      if (!resolved) {
        resolved = true;
        resolve(new Response('Telegram से स्ट्रीम शुरू करने में समय समाप्त हो गया।', { status: 504 }));
      }
    }, 25000);

    channel.port1.onmessage = (ev: MessageEvent<BridgeMessage>) => {
      const msg = ev.data;
      const msgKind = msg.kind || msg.type;
      if (msgKind === 'meta' && 'status' in msg && 'headers' in msg) {
        self.clearTimeout(timeoutId);
        const readable = new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller;
          },
          cancel() {
            channel.port1.postMessage({ kind: 'abort', type: 'abort' });
            channel.port1.close();
          },
        });
        if (!resolved) {
          resolved = true;
          resolve(
            new Response(readable, {
              status: msg.status,
              headers: msg.headers,
            }),
          );
        }
      } else if (msgKind === 'chunk' && 'data' in msg) {
        if (streamController) {
          streamController.enqueue(new Uint8Array(msg.data));
        }
      } else if (msgKind === 'end') {
        if (streamController) {
          try {
            streamController.close();
          } catch {
            // ignore already closed
          }
        }
        channel.port1.close();
      } else if (msgKind === 'error' && 'message' in msg) {
        self.clearTimeout(timeoutId);
        if (!resolved) {
          resolved = true;
          resolve(new Response(msg.message || 'स्ट्रीम त्रुटि', { status: 502 }));
        } else if (streamController) {
          try {
            streamController.error(new Error(msg.message));
          } catch {
            // ignore
          }
        }
        channel.port1.close();
      }
    };

    targetClient.postMessage(
      {
        type: 'TG_STREAM_REQUEST',
        fileId,
        rangeHeader,
        forceDownload,
      },
      [channel.port2],
    );
  });
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin) {
    const prefix = url.pathname.startsWith('/tg-media/')
      ? '/tg-media/'
      : url.pathname.startsWith('/tg-stream/')
        ? '/tg-stream/'
        : '';
    if (prefix) {
      const idStr = url.pathname.slice(prefix.length).split('/')[0];
      const fileId = Number(idStr);
      const forceDownload = url.searchParams.get('download') === '1';
      if (Number.isInteger(fileId) && fileId > 0) {
        event.respondWith(handleTelegramStream(event.request, fileId, forceDownload));
      }
    }
  }
});
