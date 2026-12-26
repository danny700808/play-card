'use strict';

// Preserve every existing production Function, then override only the two
// LINE Login endpoints with the idempotent central-entry v3 implementation.
const existingExports = require('./courseIndex');
Object.assign(exports, existingExports);

const { registerCourseLoginAuthV3 } = require('./courseLoginAuthV3');
registerCourseLoginAuthV3(exports);

const { registerUnifiedLineBindingAdmin } = require('./unifiedLineBindingAdmin');
registerUnifiedLineBindingAdmin(exports);

const { registerPersonDataAdmin } = require('./personDataAdmin');
registerPersonDataAdmin(exports);

require('./nativeEducationProjection').registerNativeEducationProjection(exports);

require('./privateCalendar').register(exports);
require('./shippingDesk').register(exports);
require('./enrollment').register(exports);
require('./parttimeOnboarding').register(exports);
exports.shippingPickingList = require('./shippingPicking').shippingPickingList;
require('./operationsSidebar').register(exports);
require('./invoiceBusinessName').register(exports);
require('./shippingInvoiceDesk').register(exports);
