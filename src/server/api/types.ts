/** Who is calling the API: the token's user (`sub`), the app (`azp`) and what the host allowed it. */
export type ApiCaller = {
  userId: string;
  clientId: string;
  scopes: ReadonlySet<string>;
};
