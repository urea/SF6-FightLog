import { createHash, randomUUID } from 'node:crypto';

// obs-websocket v5 JSON protocol, RPC 1. No subscriptions on the control socket.
// https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md
const digest = value => createHash('sha256').update(value, 'utf8').digest('base64');

function identify(hello, password) {
  const data = { rpcVersion: 1, eventSubscriptions: 0 };
  if (!hello.authentication) throw new Error('認証のないOBSには接続しません。');
  const { salt, challenge } = hello.authentication;
  if (typeof salt !== 'string' || typeof challenge !== 'string') {
    throw new Error('OBS の認証要求が不正です。');
  }
  let secret;
  try {
    secret = typeof password === 'function' ? password() : password;
  } catch {
    throw new Error('OBS の認証設定を読み込めません。');
  }
  if (!secret || typeof secret !== 'string') throw new Error('OBS のパスワードが未設定です。');
  data.authentication = digest(digest(secret + salt) + challenge);
  return data;
}

export class OBS {
  #url;
  #password;
  #timeout;
  #session;

  constructor({ port = 4469, password, timeoutMs = 5000 } = {}) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError('OBS のポート番号が不正です。');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1) throw new RangeError('タイムアウト値が不正です。');
    this.#url = 'ws://127.0.0.1:' + port;
    this.#password = password;
    this.#timeout = timeoutMs;
  }

  #connect() {
    const socket = new WebSocket(this.#url);
    const ready = Promise.withResolvers();
    const pending = new Map();
    const session = { socket, ready: ready.promise, pending, disconnect };
    const client = this;
    let phase = 'hello';
    const timer = setTimeout(() => disconnect(new Error('OBS への接続がタイムアウトしました。')), this.#timeout);

    function disconnect(error) {
      if (phase === 'closed') return;
      phase = 'closed';
      if (client.#session === session) client.#session = undefined;
      clearTimeout(timer);
      ready.reject(error);
      for (const request of pending.values()) {
        clearTimeout(request.timer);
        request.reject(error);
      }
      pending.clear();
      if (socket.readyState < 2) socket.close();
    }

    socket.addEventListener('close', ({ code }) => {
      const message = code === 4009 ? 'OBS の認証に失敗しました。'
        : code === 4010 ? 'OBS WebSocket v5 が必要です。'
        : 'OBS との接続が切れました。';
      disconnect(new Error(message));
    });
    socket.addEventListener('error', () => disconnect(new Error('OBS に接続できません。OBS の起動と WebSocket 設定を確認してください。')));
    socket.addEventListener('message', event => {
      if (phase === 'closed') return;
      try {
        const { op, d } = JSON.parse(event.data);
        if (phase === 'hello' && op === 0) {
          phase = 'identify';
          const identification = identify(d, this.#password);
          socket.send(JSON.stringify({ op: 1, d: identification }));
        } else if (phase === 'identify' && op === 2 && d.negotiatedRpcVersion === 1) {
          phase = 'ready';
          clearTimeout(timer);
          ready.resolve();
        } else if (phase === 'ready' && op === 7) {
          const request = pending.get(d.requestId);
          if (!request) return;
          if (d.requestType !== request.type || typeof d.requestStatus?.result !== 'boolean') {
            throw new Error('OBS の応答が要求と一致しません。');
          }
          pending.delete(d.requestId);
          clearTimeout(request.timer);
          if (d.requestStatus.result) {
            request.resolve(d.responseData ?? {});
          } else {
            const { code, comment } = d.requestStatus;
            const error = new Error(`OBS ${request.type} (${code}) ${comment || '操作に失敗しました。'}`);
            error.code = code;
            request.reject(error);
          }
        } else if (phase !== 'ready' || op !== 5) {
          throw new Error('想定外の OBS WebSocket メッセージです。');
        }
      } catch (error) {
        disconnect(error instanceof SyntaxError ? new Error('OBS の応答を解析できません。') : error);
      }
    });
    return session;
  }

  async call(type, data = {}) {
    const session = this.#session ??= this.#connect();
    await session.ready;
    const { socket, pending, disconnect } = session;
    if (socket.readyState !== 1 || session !== this.#session) {
      const error = new Error('OBS との接続が切れました。');
      disconnect(error);
      throw error;
    }
    const id = randomUUID();
    const payload = JSON.stringify({ op: 6, d: { requestType: type, requestId: id, requestData: data } });
    // A timed-out StartRecord may already have taken effect. Never replay a command.
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        disconnect(new Error(`OBS ${type} の応答がタイムアウトしました。OBS 側の状態を確認してください。`));
      }, this.#timeout);
      pending.set(id, { type, resolve, reject, timer });
      try {
        socket.send(payload);
      } catch {
        disconnect(new Error('OBS に要求を送信できません。'));
      }
    });
  }

  close() {
    this.#session?.disconnect(new Error('OBS との接続を終了しました。'));
  }
}
