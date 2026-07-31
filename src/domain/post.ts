export const POST_EMBED_HOST = "fxtwitter.com";

export type Post = {
  id: string;
};

const POST_ID_PATTERN = /^[1-9]\d*$/;

export const isValidPostId = (value: unknown): value is string => {
  return typeof value === "string" && POST_ID_PATTERN.test(value);
};

export const assertValidPostId: (value: unknown) => asserts value is string = (value) => {
  if (!isValidPostId(value)) {
    throw new Error("Invalid post ID");
  }
};

export const comparePostIds = (left: string, right: string): number => {
  assertValidPostId(left);
  assertValidPostId(right);

  const leftValue = BigInt(left);
  const rightValue = BigInt(right);

  if (leftValue < rightValue) {
    return -1;
  }

  if (leftValue > rightValue) {
    return 1;
  }

  return 0;
};

export const sortPostsAscending = <T extends Post>(posts: readonly T[]): T[] => {
  return [...posts].sort((left, right) => comparePostIds(left.id, right.id));
};

export const getLatestPostId = (posts: readonly Post[]): string | undefined => {
  return posts.reduce<string | undefined>((latestId, post) => {
    assertValidPostId(post.id);

    if (latestId === undefined) {
      return post.id;
    }

    return comparePostIds(post.id, latestId) > 0 ? post.id : latestId;
  }, undefined);
};

export const buildPostEmbedUrl = (handle: string, postId: string): string => {
  assertValidPostId(postId);
  return `https://${POST_EMBED_HOST}/${handle}/status/${postId}`;
};
