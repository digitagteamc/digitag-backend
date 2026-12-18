function parsePagination(query = {}, defaults = {}) {
  const pageRaw = parseInt(query.page, 10);
  const limitRaw = parseInt(query.limit, 10);

  const defaultLimit = defaults.limit ?? 20;
  const maxLimit = defaults.maxLimit ?? 100;

  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  let limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : defaultLimit;
  if (limit > maxLimit) limit = maxLimit;

  const skip = (page - 1) * limit;
  return { page, limit, skip, take: limit };
}

function buildPaginationMeta({ total, page, limit }) {
  const totalPages = limit > 0 ? Math.ceil(total / limit) : 0;
  return {
    total,
    page,
    limit,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  };
}

/**
 * Opt-in paging for lists that historically returned everything. Reads the
 * raw query string (validators may inject default page/limit), so only a
 * client that actually sends ?page= or ?limit= gets a page; older app builds
 * keep receiving the full list. Returns null when not requested.
 */
function explicitPaging(req, defaults = {}) {
  const raw = new URLSearchParams((req.originalUrl || '').split('?')[1] || '');
  if (!raw.has('page') && !raw.has('limit')) return null;
  return parsePagination({ page: raw.get('page'), limit: raw.get('limit') }, defaults);
}

/** Slice an already-built array (e.g. a cached list) into one page + meta. */
function pageOfArray(all, paging) {
  const items = all.slice(paging.skip, paging.skip + paging.take);
  return { items, meta: buildPaginationMeta({ total: all.length, page: paging.page, limit: paging.limit }) };
}

module.exports = { parsePagination, buildPaginationMeta, explicitPaging, pageOfArray };
