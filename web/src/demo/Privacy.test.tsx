import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import PublicDemoApp from "../PublicDemoApp";
import { demoServer } from "./demoTestServer";

// What a public visitor is told about their data. The statements describe the
// demo server (it logs no requests) and the published proxy configuration (an
// access log without IP address, query string or browser details; no error log).
// Changing either means changing this text, and the other way round.

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

const renderDemo = async () => {
  const server = demoServer();
  render(<StrictMode><PublicDemoApp /></StrictMode>);
  await screen.findByRole("button", { name: /One question, two pronouns/ });
  return server;
};

describe("the demo's first screen says what it keeps", () => {
  it("says it is read-only, synthetic and keeps no record of IP address or search words", async () => {
    await renderDemo();
    const about = screen.getByRole("region", { name: "About this demo" });
    expect(about).toHaveTextContent("All data here is synthetic");
    expect(about).toHaveTextContent("The demo is read-only: you cannot add or change anything");
    // Visible without opening anything.
    const short = within(about).getByText(/does not log your IP address or the words you search for/);
    expect(short.closest("details")).toBeNull();
  });

  it("has a short privacy section, folded, that opens in place", async () => {
    await renderDemo();
    const summary = screen.getByText("Privacy", { selector: "summary" });
    const details = summary.closest("details")!;
    expect(details.open).toBe(false);
    fireEvent.click(summary);
    const items = within(details).getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toHaveLength(5);
    expect(details).toHaveTextContent("no accounts, cookies, analytics or third-party scripts");
    expect(details).toHaveTextContent("only if you change it: your interface language");
    expect(details).toHaveTextContent("time, request method, path, status, size and duration");
    expect(details).toHaveTextContent("no IP address, no search words and no browser details");
    expect(details).toHaveTextContent("kept for 14 days");
    expect(details).toHaveTextContent("a copied link includes them");
    expect(details).toHaveTextContent("sees your IP address and the addresses you request");
  });

  it("says the same in Chinese", async () => {
    await renderDemo();
    fireEvent.change(screen.getByLabelText(/Interface language|Language/), { target: { value: "zh-CN" } });
    const summary = await screen.findByText("隐私", { selector: "summary" });
    const details = summary.closest("details")!;
    expect(within(details).getAllByRole("listitem", { hidden: true })).toHaveLength(5);
    expect(details).toHaveTextContent("保存 14 天");
    expect(screen.getByText(/不记录您的 IP 地址或搜索词/)).toBeInTheDocument();
  });

  it("is true of the page: only the language choice is stored, and no cookie", async () => {
    await renderDemo();
    expect(window.localStorage.length).toBe(0);
    fireEvent.change(screen.getByLabelText("Search learned material"), { target: { value: "il faut" } });
    fireEvent.submit(screen.getByLabelText("Search learned material").closest("form")!);
    await screen.findByRole("button", { name: "subjunctive after « il faut que »" });
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    fireEvent.change(screen.getByLabelText(/Interface language|Language/), { target: { value: "zh-CN" } });
    await screen.findByText("隐私", { selector: "summary" });
    expect(window.localStorage.length).toBe(1);
    expect(document.cookie).toBe("");
  });
});

describe("the shipped proxy template keeps what the page promises", () => {
  const conf = readFileSync(resolve(process.cwd(), "../scripts/demo/flh076/deploy/nginx-flh-public-demo.conf.example"), "utf-8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");

  it("logs requests without an IP address, query string, referrer or browser details", () => {
    const format = /log_format\s+flh_demo\s+([^;]+);/.exec(conf)?.[1] ?? "";
    expect(format).toContain("$request_method $uri $status");
    expect(format).not.toMatch(/\$(remote_addr|binary_remote_addr|realip|args|query_string|request\b|request_uri|http_|arg_|cookie_)/);
    expect(conf.match(/access_log[^;]*;/g)).toEqual(["access_log /var/log/nginx/flh-public-demo.access.log flh_demo;", "access_log off;"]);
  });

  it("writes no error log, whose lines would carry the address and the query string", () => {
    expect(conf.match(/error_log[^;]*;/g)).toEqual(["error_log /dev/null crit;", "error_log /dev/null crit;"]);
  });
});
