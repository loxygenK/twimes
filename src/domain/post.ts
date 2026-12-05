const POST_EMBED_HOST = "fxtwitter.com";

export type Post = {
  id: string;
};

const POST_ID_PATTERN = /^[1-9]\d*$/;

export const isValidPostId = (value: unknown): value is string => {
  return typeof value === "string" && POST_ID_PATTERN.test(value);
};

export const comparePostIds = (left: string, right: string): number => {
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

export const buildPostEmbedUrl = (handle: string, postId: string): string => {
  return `https://${POST_EMBED_HOST}/${handle}/status/${postId}`;
};
