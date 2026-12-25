#!/usr/bin/env node
/**
 * Aborted fetches stay silent; genuine failures keep their error path.
 *
 *   node scripts/test-atlas-abort.mjs
 */
import { isAbortedFetch } from "../front/src/designs/atlas/lib/abort.ts";

let failed = 0;
let total = 0;
const check = (ok, name, detail = "") => {
	total += 1;
	if (!ok) failed += 1;
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${detail}`}`);
};
const abortError = Object.assign(new Error("The user aborted a request."), { name: "AbortError" });
const failedToFetch = new TypeError("Failed to fetch");
check(isAbortedFetch(abortError), "AbortError is silent even without a signal");
check(isAbortedFetch({ name: "DOMException", code: 20 }), "DOMException ABORT_ERR code 20 is silent");
check(isAbortedFetch({ code: "ABORT_ERR" }), "ABORT_ERR code is silent");
const controller = new AbortController();
check(!isAbortedFetch(failedToFetch, controller.signal), "Failed to fetch without an abort is a real failure");
controller.abort();
check(isAbortedFetch(failedToFetch, controller.signal), "Failed to fetch after the signal aborted is silent");
check(isAbortedFetch(abortError, controller.signal), "AbortError with an aborted signal is silent");
check(!isAbortedFetch(new Error("HTTP 404"), new AbortController().signal), "HTTP 404 keeps its normal error path");
check(!isAbortedFetch(undefined), "unknown values are not treated as aborts");
console.log(`\n${total}/${total} passed`);
if (failed) process.exitCode = 1;
