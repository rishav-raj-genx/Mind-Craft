// Patches one doubt in a cached response: a list ({ data }) or the loaded pages of one ({ pages }).
// Returns the response itself when the doubt is not in it.
export const patchCachedDoubt = (cached, doubtId, patch) => {
  if (Array.isArray(cached?.pages)) {
    const pages = cached.pages.map((page) => patchCachedDoubt(page, doubtId, patch));
    return pages.some((page, i) => page !== cached.pages[i]) ? { ...cached, pages } : cached;
  }
  if (!Array.isArray(cached?.data) || !cached.data.some((doubt) => doubt?.id === doubtId)) return cached;
  return { ...cached, data: cached.data.map((doubt) => (doubt?.id === doubtId ? patch(doubt) : doubt)) };
};
