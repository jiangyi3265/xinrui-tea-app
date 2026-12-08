// Explicit browse-only projections. Defaults and auction clock projections may
// be initialized on a private clone, but these requests never persist changes.
// Settlement generation, authentication, notifications and all writes stay out.
export const snapshotReadRoutes = new Set([
  '/index/getHomeBootstrap', '/index/getLoginPageInfo', '/goods/getHallBootstrap', '/goods/checkGrabEntry',
  '/goods/getLootList', '/loodgoods/getCategoryGoodsList', '/goods/getPurchaseNum',
  '/category/getCategoryGoodsList', '/goods/getCategory',
  '/index/close_consignment', '/index/getSubscribeSetting',
  '/index/getStoreInfo', '/index/getBannerList', '/index/getNavLists',
  '/index/getShareInfo', '/notice/getNotice', '/member/getNotice', '/certification/getIsRealName',
  '/certification/status', '/team/getTypesList', '/team/getIsCollageList',
  '/score/getScoreShopList', '/member/getMemberDetails', '/member/personProfit',
  '/team/dashboard', '/team/distribution',
]);

export function snapshotReadAllowed(request) {
  return !request.actor && ['GET', 'POST'].includes(request.method) && snapshotReadRoutes.has(request.route);
}
