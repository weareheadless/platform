import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "esbuild";
import { IntakeChat } from "../src/components/intake-chat";
import { YourSite } from "../src/components/your-site";
import type { BusinessProfile } from "../src/lib/profile";
import SettingsPage from "../src/app/c/[customerId]/settings/page";
import SignInPage from "../src/app/sign-in/[[...sign-in]]/page";
import SignUpPage from "../src/app/sign-up/[[...sign-up]]/page";

const settingsMocks = vi.hoisted(() => ({
  requireAccess: vi.fn(async () => ({ role: "owner" })),
  db: vi.fn(async () => ({ prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }), first: async () => null }) }) })),
  crawlseoConfigured: vi.fn(async () => false),
  readSiteContext: vi.fn(),
  readProfile: vi.fn(),
  readBindings: vi.fn(async () => []),
}));

vi.mock("@/lib/auth", () => ({ requireAccess: settingsMocks.requireAccess, readCustomerIdentity: async () => null }));
vi.mock("@/lib/db", async original => ({
  ...await original<typeof import("@/lib/db")>(),
  db: settingsMocks.db,
}));
vi.mock("@/lib/crawlseo", () => ({ crawlseoConfigured: settingsMocks.crawlseoConfigured, readSiteContext: settingsMocks.readSiteContext }));
vi.mock("@/lib/profile", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/profile")>("../src/lib/profile");
  return { ...actual, readProfile: settingsMocks.readProfile };
});
vi.mock("@/lib/views", () => ({ readBindings: settingsMocks.readBindings }));
vi.mock("@/lib/plain", () => ({ LANES: {}, friendlySchedule: (value: string | null) => value }));
vi.mock("@/app/c/[customerId]/settings/actions", () => ({ saveBusinessProfileAction: vi.fn() }));
vi.mock("@clerk/nextjs", () => ({
  SignIn: () => <div className="cl-rootBox" data-clerk-component="sign-in">Sign-in provider fixture</div>,
  SignUp: () => <div className="cl-rootBox" data-clerk-component="sign-up">Sign-up provider fixture</div>,
}));

vi.mock("@/app/c/[customerId]/site/new/actions", () => ({
  createSiteFromProfileAction: vi.fn(), intakeFinishAction: vi.fn(), intakePhotoAction: vi.fn(),
  intakeRemovePhotoAction: vi.fn(), intakeReplyAction: vi.fn(),
}));
vi.mock("@/app/c/[customerId]/opportunities/site-actions", () => ({
  retrySiteAction: vi.fn(), createSiteAction: vi.fn(),
}));
vi.mock("@/components/icon", () => ({ Icon: () => <span aria-hidden="true" /> }));
vi.mock("@/components/refresh-while", () => ({ RefreshWhile: () => null }));
vi.mock("@/components/start-creating", () => ({ StartCreating: () => null }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));

const profile: BusinessProfile = {
  id: "fixture-profile", customer_id: "fixture-business", site_id: null, status: "ready",
  name: "Northstar Bakery", language: "en", audience: "Neighbours and local cafes",
  market: "Lyon", brand_voice: "Warm and direct", services: ["Sourdough", "Pastries"],
  topics: [], goals: ["Take birthday cake orders"], competitors: [],
  facts: ["Open Tuesday to Sunday"], brandscript: null, brief: "Fixture business brief", photos: [],
  sync_state: "failed", sync_detail: "Connection unavailable", synced_at: null,
  revision: 1, published_json: null, knowledge_document_id: null, knowledge_revision: null,
  knowledge_state: null, knowledge_detail: null, knowledge_published_at: null,
  created_at: "2026-12-07T12:00:00Z", updated_at: "2026-12-07T12:00:00Z",
};
const messages = [{ id: "hello", role: "assistant" as const, body: "What does your business offer?", created_at: "2026-12-07T12:00:00Z" }];

function fixture(content: React.ReactNode, title: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><link rel="stylesheet" href="/globals.css"><link rel="stylesheet" href="/workspace-system.css"><link rel="stylesheet" href="/setup-workspace.css"></head><body><main class="page">${content}</main></body></html>`;
}

describe("onboarding and settings design", () => {
  beforeEach(() => vi.stubGlobal("React", React));
  it("keeps a populated intake brief reviewable and preserves the build action", () => {
    const html = renderToStaticMarkup(<IntakeChat customerId="fixture-business" profile={profile} messages={messages} />);
    expect(html).toContain("Review the brief");
    expect(html).toContain("Northstar Bakery");
    expect(html).toContain("Build my site");
    expect(html).toContain("Add photos");
  });
  it("renders the design picker with auto selected and only declared demo links", () => {
    const html = renderToStaticMarkup(<IntakeChat customerId="fixture-business" profile={profile} messages={messages} designs={{
      atelier: { name: "Atelier", tagline: "Bold", bestFor: [], ecommerce: false, pages: [], recipe: "", demo: "https://example.test" },
      hearth: { name: "Hearth", tagline: "Warm", bestFor: [], ecommerce: false, pages: [], recipe: "" },
    }} />);
    expect(html).toMatch(/name="design" checked="" value="auto"/);
    expect(html).toContain('value="atelier"');
    expect(html).toContain('src="/designs/atelier.jpg"');
    expect(html).toContain('href="https://example.test"');
    expect(html).not.toContain("See it live ↗</a><span");
    expect((html.match(/See it live ↗/g) ?? [])).toHaveLength(1);
  });
  it("routes no-site creation to the single conversation, and shows truthful creation/failure states", () => {
    const noSite = renderToStaticMarkup(<YourSite customerId="fixture-business" customerName="Northstar Bakery" site={null} />);
    const creating = renderToStaticMarkup(<YourSite customerId="fixture-business" site={{ id: "fixture-site", customer_id: "fixture-business", name: "Northstar Bakery", url: "https://fixture.invalid", status: "creating", step: null, error: null, release: null, brief: null, brief_used_at: null, design: null, direction: null, domain: null, domain_id: null, domain_status: null, provider: "emdash", external_ref: null, code_repo: null, updated_at: "2026-12-07T12:00:00Z" }} />);
    const failed = renderToStaticMarkup(<YourSite customerId="fixture-business" site={{ id: "fixture-site", customer_id: "fixture-business", name: "Northstar Bakery", url: "https://fixture.invalid", status: "failed", step: null, error: "Build failed", release: null, brief: null, brief_used_at: null, design: null, direction: null, domain: null, domain_id: null, domain_status: null, provider: "emdash", external_ref: null, code_repo: null, updated_at: "2026-12-07T12:00:00Z" }} />);
    expect(noSite).toContain("/c/fixture-business/site/new");
    expect(noSite).not.toContain('class="brief-form"');
    expect(creating).toContain("when provisioning finishes");
    expect(creating).not.toContain("20 seconds");
    expect(failed).toContain("Try again");
    const dir = process.env.WORKSPACE_VISUAL_DIR;
    if (dir) {
      writeFileSync(`${dir}/website-empty.html`, fixture(noSite, "Website setup fixture"));
      writeFileSync(`${dir}/website-creating.html`, fixture(creating, "Website provisioning fixture"));
      writeFileSync(`${dir}/website-failed.html`, fixture(failed, "Website failure fixture"));
    }
  });
  it("renders the actual settings page with profile first and explicit failed-sync status", async () => {
    settingsMocks.readProfile.mockResolvedValue(profile);
    const html = renderToStaticMarkup(await SettingsPage({ params: Promise.resolve({ customerId: "fixture-business" }) }));
    expect(html.indexOf("Business profile")).toBeLessThan(html.indexOf("Service configuration"));
    expect(html).toContain("CrawlSEO sync failed (Connection unavailable).");
    expect(html).toContain("Save profile");
    expect(html).toContain("CrawlSEO sync failed (Connection unavailable).");
    expect(html).not.toContain("coming soon");
    expect(html).not.toContain("disabled");
    if (process.env.WORKSPACE_VISUAL_DIR) writeFileSync(`${process.env.WORKSPACE_VISUAL_DIR}/settings.html`, fixture(html, "Settings fixture"));
  });
  it("keeps Clerk sign-in/up provider components inside the compact outer composition", async () => {
    const signIn = renderToStaticMarkup(SignInPage());
    const signUp = renderToStaticMarkup(SignUpPage());
    expect(signIn).toContain("Sign-in provider fixture");
    expect(signUp).toContain("Sign-up provider fixture");
    expect(signUp).toContain("Create an account to set up your business and website.");
    const dir = process.env.WORKSPACE_VISUAL_DIR;
    if (dir) {
      writeFileSync(`${dir}/sign-in.html`, fixture(signIn, "Sign in fixture"));
      writeFileSync(`${dir}/sign-up.html`, fixture(signUp, "Sign up fixture"));
    }
  });
  it("exports setup fixtures for local browser review when requested", () => {
    const dir = process.env.WORKSPACE_VISUAL_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const intake = renderToStaticMarkup(<IntakeChat customerId="fixture-business" profile={profile} messages={messages} />);
    writeFileSync(`${dir}/intake.html`, fixture(`<section class="start intake">${intake}</section>`, "Intake fixture"));
    writeFileSync(`${dir}/auth.html`, fixture(`<section class="auth-page setup-workspace"><h1 class="auth-title">Choose a business</h1><p class="auth-lead">Select an existing business or create one to continue.</p><div class="cl-rootBox">Provider-owned organization chooser fixture</div></section>`, "Auth fixture"));
  });
  it("exports a hydrated fake-action profile form for save/retry browser checks", async () => {
    const dir = process.env.WORKSPACE_VISUAL_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const entry = `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { ProfileForm } from "./src/components/profile-form";
      let attempts = 0;
      const action = async (data) => {
        attempts++;
        window.profileAttempts = attempts;
        if (attempts === 1) throw new Error("fixture network failure");
        await new Promise((resolve) => setTimeout(resolve, 300));
        window.savedName = data.get("name");
      };
      createRoot(document.getElementById("mount")).render(
        <ProfileForm action={action} initialValues={{name:"Fixture business",services:"Bread"}} syncMessage="SEO sync status: not confirmed.">
          <section className="profile-group">
            <h3>Business</h3>
            <label><span>Business name</span><input name="name" defaultValue="Fixture business" /></label>
            <label><span>Services</span><textarea name="services" defaultValue="Bread" /></label>
          </section>
          <a href="/leave-settings">Leave settings</a>
        </ProfileForm>
      );
    `;
    await build({
      stdin: { contents: entry, resolveDir: process.cwd(), sourcefile: "profile-form-harness.tsx", loader: "tsx" },
      bundle: true, platform: "browser", format: "iife", target: "es2020",
      outfile: resolve(dir, "profile-form-harness.js"),
    });
    writeFileSync(resolve(dir, "profile-form.html"), `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Profile form interaction fixture</title><link rel="stylesheet" href="/globals.css"><link rel="stylesheet" href="/workspace-system.css"><link rel="stylesheet" href="/setup-workspace.css"></head><body><main class="page"><section class="block"><h1>Settings · interaction fixture</h1><div id="mount"></div></section></main><script src="/profile-form-harness.js"></script></body></html>`);
  });
});
