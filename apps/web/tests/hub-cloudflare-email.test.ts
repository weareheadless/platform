import { beforeEach, describe, expect, it, vi } from "vitest";

const { send } = vi.hoisted(() => ({ send: vi.fn(async (_message: unknown) => ({ messageId: "id" })) }));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({ env: { EMAIL: { send }, MAIL_FROM_ADDRESS: "from@example.com" } }),
}));

import { deliverMail } from "@/lib/hub/connectors/cloudflare-email";

describe("Cloudflare email attachments", () => {
  beforeEach(() => send.mockClear());
  it("sets attachment disposition and omits attachments when empty", async () => {
    await deliverMail({ to: ["a@example.com"], subject: "S", text: "T", fromName: "F", attachments: [{ filename: "booking.ics", type: "text/calendar", content: "YWJj" }] });
    expect(send.mock.calls[0]?.[0]).toMatchObject({ attachments: [{ filename: "booking.ics", type: "text/calendar", content: "YWJj", disposition: "attachment" }] });
    await deliverMail({ to: ["a@example.com"], subject: "S", text: "T", fromName: "F" });
    expect(send.mock.calls[1]?.[0]).not.toHaveProperty("attachments");
  });
});
