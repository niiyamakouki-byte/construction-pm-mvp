import { beforeEach, describe, expect, it, vi } from "vitest";

const notifyMock = vi.fn();
const relayMock = vi.fn(async () => ({ status: "skipped", reason: "not_configured" }));

vi.mock("../../lib/contact-webhook/contact-webhook-receiver.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../lib/contact-webhook/contact-webhook-receiver.js")>();
  return { ...actual, receiveContactSubmissionAndNotify: (...a: unknown[]) => notifyMock(...a) };
});
vi.mock("../../lib/contact-webhook/discord-inquiry-relay.js", () => ({
  relayInquiryToDiscord: (...a: unknown[]) => relayMock(...(a as [])),
}));

const { default: handler } = await import("./contact.js");

function makeRes() {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(b: unknown) {
      res.body = b;
    },
    setHeader(k: string, v: string) {
      res.headers[k] = v;
    },
  };
  return res;
}

let n = 0;
function req(payload: Record<string, unknown>, ip = `10.0.0.${++n}`) {
  return { method: "POST", headers: { "x-forwarded-for": ip }, body: { payload } };
}
const valid = () => ({ name: "山田", email: `u${++n}@example.com`, message: `相談 ${n}` });

describe("POST /api/push/contact", () => {
  beforeEach(() => {
    notifyMock.mockReset();
    relayMock.mockClear();
  });

  it("ハニーポットは 200 で黙って破棄（通知も中継もしない）", async () => {
    const res = makeRes();
    await handler(req({ ...valid(), website: "x" }), res);
    expect(res.statusCode).toBe(200);
    expect(notifyMock).not.toHaveBeenCalled();
    expect(relayMock).not.toHaveBeenCalled();
  });

  it("正常受付時は Discord 中継を試みる", async () => {
    const p = valid();
    notifyMock.mockImplementation(async () => ({
      ok: true,
      notification: {
        submission: { id: "s1", ...p, source: "laporta-hp", timestamp: "t" },
        email: { id: "e1" },
        estimate: {},
      },
    }));
    const res = makeRes();
    await handler(req(p), res);
    expect(res.statusCode).toBe(200);
    expect(relayMock).toHaveBeenCalledTimes(1);
  });

  it("メール送信失敗(502)でも中継は試みる", async () => {
    notifyMock.mockRejectedValue(new Error("RESEND_API_KEY が未設定です"));
    const res = makeRes();
    await handler(req(valid()), res);
    expect(res.statusCode).toBe(502);
    expect(relayMock).toHaveBeenCalledTimes(1);
  });

  it("同一内容の連投は 429 + Retry-After", async () => {
    notifyMock.mockResolvedValue({ ok: false, errors: [] });
    const p = valid();
    await handler(req(p), makeRes());
    const res = makeRes();
    await handler(req(p), res);
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers["Retry-After"])).toBeGreaterThan(0);
  });
});
