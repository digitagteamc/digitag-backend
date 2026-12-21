const { search: runSearch } = require('./search.service');
const { success } = require('../../utils/apiResponse');

async function search(req, res, next) {
    try {
        const { q, limit, page } = req.query;
        const lim = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 50);
        const pg = Math.max(parseInt(page, 10) || 1, 1);
        const { meta, ...results } = await runSearch(req.user, q, lim, pg);
        return success(res, { data: results, meta });
    } catch (err) {
        next(err);
    }
}

module.exports = { search };
