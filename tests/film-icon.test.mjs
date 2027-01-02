import assert from "node:assert/strict";
import test from "node:test";
import {renderFilmIcon} from "../api/film-icon.mjs";

// Synthetic square 1024px solid-color WebP.
const encodedIcon = "UklGRlAAAABXRUJQVlA4TEMAAAAv/8P/AAfQ6nqXuP8BgUCyv/kERfQ/4z//+c9//vOf//znP//5z3/+85///Oc///nPf/7zn//85z//+c9//vOf//zfAA==";
const iconBytes = Buffer.from(encodedIcon, "base64");
const title = '여름 "바다" 여행';
const apiKey = "mock-openai-key";

test("film icon sends one square WebP request with the title as its sole user input", async () => {
  const result = await renderFilmIcon(" " + title + " ", {
    apiKey,
    fetcher:async (url, options) => {
      const body = JSON.parse(options.body);
      assert.equal(url, "https://api.openai.com/v1/images/generations");
      assert.equal(options.method, "POST");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Authorization, "Bearer " + apiKey);
      assert.ok(options.signal instanceof AbortSignal);
      assert.equal(body.model, "gpt-image-2.6-flare");
      assert.equal(body.n, 1);
      assert.equal(body.output_format, "webp");
      assert.equal(body.size, "1024x1024");
      assert.ok(body.prompt.endsWith("Film title: " + JSON.stringify(title)));
      return Response.json({data:[{b64_json:encodedIcon}]});
    }
  });
  assert.deepEqual(result, {status:200,image:iconBytes});
});

test("film icon validates inputs before contacting the image service", async () => {
  const fetcher = async () => assert.fail("Unexpected provider call");
  assert.equal((await renderFilmIcon(" ", {apiKey,fetcher})).status, 400);
  assert.equal((await renderFilmIcon("가".repeat(51), {apiKey,fetcher})).status, 400);
  assert.equal((await renderFilmIcon(title, {apiKey:"",fetcher})).status, 503);
});

test("film icon rejects malformed or oversized image responses", async () => {
  const wrongChunk = Buffer.from(iconBytes);
  wrongChunk.write("WAVE", 12);
  const invalid = [
    Response.json({data:[{b64_json:wrongChunk.toString("base64")}]}),
    Response.json({data:[{b64_json:encodedIcon + " "}]}),
    new Response("x".repeat(1024 * 1024 + 8193))
  ];
  for (const response of invalid) {
    const result = await renderFilmIcon(title, {apiKey,fetcher:async () => response});
    assert.equal(result.status, 502);
    assert.equal(result.image, undefined);
  }
});

test("film icon handles provider and disconnect failures without exposing service details", async () => {
  for (const [status, expected] of [[403,503],[429,429],[500,502]]) {
    const result = await renderFilmIcon(title, {
      apiKey,
      fetcher:async () => new Response("internal provider details", {status})
    });
    assert.equal(result.status, expected);
    assert.doesNotMatch(result.error, /internal provider details/);
  }
  const controller = new AbortController();
  let observedAbort = false;
  const result = await renderFilmIcon(title, {
    apiKey,
    signal:controller.signal,
    fetcher:async (_url, {signal}) => {
      controller.abort();
      observedAbort = signal.aborted;
      signal.throwIfAborted();
    }
  });
  assert.equal(observedAbort, true);
  assert.equal(result.status, 502);
});
