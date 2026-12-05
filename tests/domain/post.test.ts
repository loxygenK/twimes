import { describe, expect, it } from "vitest";

import {
  buildPostEmbedUrl,
  comparePostIds,
  isValidPostId,
  sortPostsAscending,
} from "../../src/domain/post";

describe("post domain", () => {
  it.each(["1", "2082377523619643618"])("accepts a positive decimal post ID: %s", (postId) => {
    expect(isValidPostId(postId)).toBe(true);
  });

  it.each([undefined, null, 1, "", "0", "01", "-1", "1.5", "abc"])(
    "rejects an invalid post ID: %s",
    (postId) => {
      expect(isValidPostId(postId)).toBe(false);
    },
  );

  it("compares post IDs as integers rather than strings", () => {
    expect(comparePostIds("9", "10")).toBe(-1);
    expect(comparePostIds("10", "9")).toBe(1);
    expect(comparePostIds("10", "10")).toBe(0);
  });

  it("sorts posts from oldest to newest without changing the input", () => {
    const posts = [
      { id: "2082377523619643618", text: "newest" },
      { id: "9", text: "oldest" },
      { id: "2081359177629479161", text: "middle" },
    ];

    expect(sortPostsAscending(posts)).toEqual([
      { id: "9", text: "oldest" },
      { id: "2081359177629479161", text: "middle" },
      { id: "2082377523619643618", text: "newest" },
    ]);
    expect(posts.map((post) => post.id)).toEqual([
      "2082377523619643618",
      "9",
      "2081359177629479161",
    ]);
  });

  it("builds a fxtwitter embed URL", () => {
    expect(buildPostEmbedUrl("su8ru_n", "2082377523619643618")).toBe(
      "https://fxtwitter.com/su8ru_n/status/2082377523619643618",
    );
  });
});
