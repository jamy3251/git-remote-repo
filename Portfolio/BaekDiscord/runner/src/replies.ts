/**
 * Answers from the phone: the person replies to DevHub's Telegram message and the answer comes back here.
 *
 * Only the bot's own chat (NOTIFY_TELEGRAM_CHAT_ID) is listened to; a message from anyone else is dropped
 * unread. Long polling (getUpdates) needs no address the internet can reach. When another program already
 * reads this bot (409 from Telegram), this stops instead of fighting it for the messages.
 */

type Fetch = typeof fetch;

export interface InboundText {
  text: string;
  /** The text of the message this one answers, when it is a reply. */
  replyTo: string | null;
}

export interface ReplyListener {
  stop(): void;
  readonly state: "listening" | "stopped" | "taken";
}

export function telegramReplies(o: {
  token: string;
  chatId: string;
  onText: (m: InboundText) => Promise<string | null> | string | null;
  fetch?: Fetch;
  log?: (msg: string) => void;
  /** Seconds Telegram holds a poll open. */
  holdS?: number;
}): ReplyListener {
  const f = o.fetch ?? fetch;
  const api = (method: string) => `https://api.telegram.org/bot${o.token}/${method}`;
  let offset = 0;
  let state: ReplyListener["state"] = "listening";
  let abort: AbortController | null = null;
  const send = (text: string) =>
    f(api("sendMessage"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: o.chatId, text }) }).catch(() => undefined);

  const loop = async () => {
    let wait = 0;
    while (state === "listening") {
      if (wait) await new Promise((r) => setTimeout(r, wait).unref?.());
      if (state !== "listening") return;
      abort = new AbortController();
      try {
        const res = await f(api("getUpdates"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ offset, timeout: o.holdS ?? 25, allowed_updates: ["message"] }),
          signal: abort.signal,
        });
        if (res.status === 409) {
          state = "taken";
          o.log?.("다른 프로그램이 이 텔레그램 봇의 메시지를 읽고 있어 휴대폰 답 받기를 멈춥니다");
          return;
        }
        if (!res.ok) throw new Error(`telegram ${res.status}`);
        const body = (await res.json()) as { result?: Array<{ update_id: number; message?: { chat?: { id?: number | string }; text?: string; reply_to_message?: { text?: string } } }> };
        wait = 0;
        for (const u of body.result ?? []) {
          offset = Math.max(offset, u.update_id + 1);
          const m = u.message;
          if (!m?.text || String(m.chat?.id) !== String(o.chatId)) continue;
          try {
            const reply = await o.onText({ text: m.text, replyTo: m.reply_to_message?.text ?? null });
            if (reply) await send(reply);
          } catch (e) {
            await send(`답을 넣지 못했습니다: ${(e as Error).message.slice(0, 160)}`);
          }
        }
      } catch (e) {
        if (state !== "listening") return;
        o.log?.(`텔레그램 답 받기 오류: ${(e as Error).message.slice(0, 120)}`);
        wait = Math.min((wait || 5_000) * 2, 5 * 60_000);
      }
    }
  };
  void loop();
  return {
    stop() {
      state = "stopped";
      abort?.abort();
    },
    get state() {
      return state;
    },
  };
}
