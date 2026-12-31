// Điều hướng giữa 5 màn hình — mỗi màn là 1 <template> trong index.html.
import { $ } from './utils.js';
import { state } from './state.js';
import { destroyOrderTable } from './table-sticky.js';
import { bindLoaiSeg, syncLoaiSeg } from './loai-hang.js';
import { initOrderView, loadOrderData, leaveSessionForLoai } from './views/order.js';
import { initApprovalView, renderManageList } from './views/manage.js';
import { initAuditView } from './views/audit.js';
import { initConfigView } from './views/config.js';
import { initCatalogView, renderCatalogByLoai } from './views/catalog.js';
import { initReportView, loadReport } from './views/report.js';
import { initBacktestView, runBacktest } from './views/backtest.js';

const VIEWS = {
  order: initOrderView,
  approval: initApprovalView,
  audit: initAuditView,
  config: initConfigView,
  catalog: initCatalogView,
  report: initReportView,
  backtest: initBacktestView,
};

// Đổi thẻ Phân loại: mỗi tab tự nạp / lọc lại. Tab không có ở đây thì không hiện thẻ.
const LOAI_HANDLERS = {
  order: () => loadOrderData(),
  approval: renderManageList,
  catalog: renderCatalogByLoai,
  report: loadReport,
  backtest: runBacktest,
};

export function renderView() {
  bindLoaiSeg(LOAI_HANDLERS, leaveSessionForLoai);
  syncLoaiSeg();
  destroyOrderTable();   // dọn header nổi + observer của màn trước

  const main = $('#main');
  main.innerHTML = '';
  const tpl = $('#tpl-' + state.view);
  if (!tpl) { main.innerHTML = '<div class="empty-state">Màn hình không tồn tại</div>'; return; }
  main.appendChild(tpl.content.cloneNode(true));

  const bars = { order: 'orderFilterBar', approval: 'approvalFilterBar', catalog: 'catalogFilterBar', audit: 'auditFilterBar', report: 'reportFilterBar' };
  for (const [view, id] of Object.entries(bars)) {
    const el = $('#' + id);
    if (el) el.classList.toggle('hidden', state.view !== view);
  }

  const init = VIEWS[state.view];
  if (init) init();
}
