export type OAuthTokenSet = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
};

export type SourceAuthorization = OAuthTokenSet & {
  userId: string;
};

export type OAuthSetupState = {
  state: string;
  codeVerifier: string;
  createdAt: number;
};
