self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (!url.pathname.startsWith('/tg-media/')) {
    return;
  }

  event.respondWith(handleTelegramMediaRequest(event.request, url));
});

async function handleTelegramMediaRequest(request, url) {
  const fileIdStr = url.pathname.replace('/tg-media/', '').split('/')[0];
  const fileId = Number(fileIdStr);
  if (!Number.isInteger(fileId) || fileId <= 0) {
    return new Response('Invalid file id', { status: 400 });
  }

  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (!clients || clients.length === 0) {
    return new Response('No active app tab found to stream from Telegram.', { status: 503 });
  }

  const targetClient = clients.find((c) => c.focused) || clients[0];
  const rangeHeader = request.headers.get('range') || '';
  const forceDownload = url.searchParams.get('download') === '1';

  return new Promise((resolve) => {
    const channel = new MessageChannel();
    let settled = false;
    let streamController = null;

    const timeoutId = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(new Response('Telegram stream timeout', { status: 504 }));
      }
    }, 25000);

    const stream = new ReadableStream({
      start(controller) {
        streamController = controller;
      },
      cancel() {
        try {
          channel.port1.postMessage({ type: 'abort' });
          channel.port1.close();
        } catch {
          // ignore
        }
      },
    });

    channel.port1.onmessage = (msgEvent) => {
      const msg = msgEvent.data;
      if (!msg) return;

      if (msg.type === 'meta') {
        clearTimeout(timeoutId);
        if (!settled) {
          settled = true;
          resolve(
            new Response(stream, {
              status: msg.status || 200,
              headers: msg.headers || {},
            }),
          );
        }
      } else if (msg.type === 'chunk') {
        if (streamController) {
          try {
            streamController.enqueue(new Uint8Array(msg.data));
          } catch {
            channel.port1.postMessage({ type: 'abort' });
          }
        }
      } else if (msg.type === 'end') {
        clearTimeout(timeoutId);
        if (streamController) {
          try {
            streamController.close();
          } catch {
            // ignore
          }
        }
        channel.port1.close();
      } else if (msg.type === 'error') {
        clearTimeout(timeoutId);
        if (!settled) {
          settled = true;
          resolve(new Response(msg.message || 'Telegram stream error', { status: msg.status || 502 }));
        } else if (streamController) {
          try {
            streamController.error(new Error(msg.message || 'Stream error'));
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
