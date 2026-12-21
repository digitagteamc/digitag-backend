// Older Creator categories (from the first category list) that mean the same thing as a
// current home-screen category. Creators who picked an older one still show up when someone
// opens the current category (GET /follows/by-category). Profiles keep their own category;
// this only widens the list. Keys and values are Category slugs.
// "Automotive" has no matching home category and is left out on purpose.
const RELATED_CATEGORY_SLUGS = Object.freeze({
  'lifestyle-living': ['lifestyle', 'fashion-lifestyle'],
  fashion: ['fashion-lifestyle'],
  beauty: ['beauty-skincare'],
  'business-and-startups': ['business-finance'],
  'finance-and-investments': ['business-finance'],
  fitness: ['fitness-health'],
  health: ['fitness-health'],
  food: ['food-cooking'],
  'gaming-and-anime': ['gaming'],
  'home-and-decor': ['home-garden'],
  'family-kids-and-pets': ['parenting'],
  // No Art or Music tile on the home screen: Entertainment is the closest.
  entertainment: ['art-creativity', 'arts', 'music'],
});

module.exports = { RELATED_CATEGORY_SLUGS };
