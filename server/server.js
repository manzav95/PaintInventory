require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const path = require('path');
const fs = require('fs');
const db = require('./database');
const { Database } = require('./database');
const { sendLowStockAlertEmail } = require('./lowStockAlertEmail');

// Try to load optional dependency (for Excel export)
let XLSX;
try {
  XLSX = require('xlsx');
} catch (error) {
  console.warn('Excel export library not installed. Run: cd server && npm install');
  console.warn('Excel export features will be disabled until xlsx is installed.');
}

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors({
  exposedHeaders: ["Content-Disposition"],
}));
app.use(bodyParser.json({ limit: '12mb' }));

// Initialize database
db.connect().catch(err => {
  console.error('Failed to initialize database:', err);
  process.exit(1);
});

// Routes

// Get all items
app.get('/api/items', async (req, res) => {
  try {
    const items = await db.getAllItems();
    res.json(items);
  } catch (error) {
    console.error('Error fetching items:', error);
    res.status(500).json({ error: 'Failed to fetch items' });
  }
});

// Recompute custom paint/stain recycle_date (9 months after latest check-out/receiving, or lot date).
app.post('/api/items/sync-recycle-dates', async (req, res) => {
  try {
    const result = await db.syncAllCustomRecycleDatesFromAudit();
    res.json(result);
  } catch (error) {
    console.error('Error syncing recycle dates:', error);
    res.status(500).json({ error: 'Failed to sync recycle dates' });
  }
});

// Suggested on-hand stock (2 weeks) from ~6 months of check-outs.
// Eligible: standard colors (paint/precat/stain/dye) + primer/clear/catalyst.
app.get('/api/items/stock-estimates', async (req, res) => {
  try {
    const itemId =
      req.query.itemId != null ? String(req.query.itemId).trim() : null;
    const lookbackDays =
      req.query.lookbackDays != null ? Number(req.query.lookbackDays) : 182;
    const targetWeeks =
      req.query.targetWeeks != null ? Number(req.query.targetWeeks) : 2;
    const estimates = await db.getStockEstimates({
      itemId: itemId || null,
      lookbackDays,
      targetWeeks,
    });
    res.json({ estimates });
  } catch (error) {
    console.error('Error fetching stock estimates:', error);
    res.status(500).json({ error: 'Failed to fetch stock estimates' });
  }
});

// OCR Finish Quantities Report screenshot → color + Cab LF (+ gallons = LF/6).
app.post('/api/finish-quantities/ocr', async (req, res) => {
  try {
    const image =
      (req.body && (req.body.image || req.body.imageBase64 || req.body.data)) ||
      null;
    if (!image) {
      return res.status(400).json({ error: 'Missing image (base64 or data URL)' });
    }
    const {
      ocrFinishQuantitiesImage,
    } = require('./finishQuantitiesOcr');
    const result = await ocrFinishQuantitiesImage(image);
    res.json({
      success: true,
      rows: result.rows || [],
      textPreview: String(result.text || '').slice(0, 2000),
    });
  } catch (error) {
    console.error('Error OCR finish quantities:', error);
    res.status(500).json({
      error: error.message || 'Failed to read screenshot',
    });
  }
});

// Parse pasted Finish Quantities text (no OCR).
app.post('/api/finish-quantities/parse', async (req, res) => {
  try {
    const text = req.body && req.body.text != null ? String(req.body.text) : '';
    if (!text.trim()) {
      return res.status(400).json({ error: 'Missing text' });
    }
    const { parseFinishQuantitiesText } = require('./finishQuantitiesOcr');
    const rows = parseFinishQuantitiesText(text);
    res.json({ success: true, rows });
  } catch (error) {
    console.error('Error parsing finish quantities:', error);
    res.status(500).json({ error: 'Failed to parse text' });
  }
});

// Zero quantity on all custom paint/stain items (admin inventory reset).
app.post('/api/items/zero-custom-quantities', async (req, res) => {
  try {
    const userName =
      (req.body && req.body.userName && String(req.body.userName).trim()) ||
      'admin';
    const result = await db.zeroAllCustomQuantities(userName);
    res.json(result);
  } catch (error) {
    console.error('Error zeroing custom quantities:', error);
    res.status(500).json({ error: 'Failed to zero custom quantities' });
  }
});

// Zero custom paint/stain with no quantity transaction in the past N days (default 2).
app.post('/api/items/zero-stale-custom-quantities', async (req, res) => {
  try {
    const userName =
      (req.body && req.body.userName && String(req.body.userName).trim()) ||
      'admin';
    const rawDays = req.body && req.body.staleDays;
    const staleDays =
      rawDays != null && Number(rawDays) > 0 ? Number(rawDays) : 2;
    const result = await db.zeroCustomQuantities({ userName, staleDays });
    res.json(result);
  } catch (error) {
    console.error('Error zeroing stale custom quantities:', error);
    res.status(500).json({ error: 'Failed to zero stale custom quantities' });
  }
});

// Backfill custom color job history from existing order lines (past + present).
app.post('/api/items/sync-job-history', async (req, res) => {
  try {
    const result = await db.syncItemJobHistoryFromOrderLines();
    res.json(result);
  } catch (error) {
    console.error('Error syncing job history:', error);
    res.status(500).json({ error: 'Failed to sync job history' });
  }
});

// Link a job number to an item (custom color history) without requiring a PO.
app.post('/api/items/:id/jobs', async (req, res) => {
  try {
    const itemId = decodeURIComponent(req.params.id || '').trim();
    const jobName =
      req.body && req.body.jobName != null
        ? String(req.body.jobName).trim()
        : '';
    if (!itemId) {
      return res.status(400).json({ success: false, error: 'Item ID is required.' });
    }
    if (!jobName) {
      return res.status(400).json({ success: false, error: 'Job number is required.' });
    }
    const item = await db.getItem(itemId);
    if (!item) {
      return res.status(404).json({ success: false, error: 'Item not found.' });
    }
    const result = await db.upsertItemJobHistory(itemId, jobName);
    res.json(result);
  } catch (error) {
    console.error('Error adding job to item:', error);
    res.status(500).json({ success: false, error: 'Failed to add job number.' });
  }
});

// Get single item
app.get('/api/items/:id', async (req, res) => {
  try {
    const id = decodeURIComponent(req.params.id);
    const item = await db.getItem(id);
    if (item) {
      res.json(item);
    } else {
      res.status(404).json({ error: 'Item not found' });
    }
  } catch (error) {
    console.error('Error fetching item:', error);
    res.status(500).json({ error: 'Failed to fetch item' });
  }
});

// Add item
app.post('/api/items', async (req, res) => {
  try {
    const id = req.body && req.body.id != null ? String(req.body.id).trim() : '';
    if (!id) {
      return res.status(400).json({ success: false, error: 'ID is required.' });
    }
    const auditUserName = (req.body && req.body.userName && String(req.body.userName).trim()) || 'unknown';
    const result = await db.addItem(req.body);
    if (result.success) {
      // Log audit with new quantity (initial quantity for new items)
      await db.addAuditLog('add', req.body.id, auditUserName, {
        itemId: req.body.id,
        name: req.body.name,
        quantity: req.body.quantity || 0,
        newQuantity: req.body.quantity || 0, // Store the total quantity after this transaction
      });
      await db.updateRecycleDateFromLastActivity(req.body.id);
      res.json(result);
    } else {
      res.status(400).json(result);
    }
  } catch (error) {
    console.error('Error adding item:', error);
    res.status(500).json({ success: false, error: 'Failed to add item' });
  }
});

// Update item
app.put('/api/items/:id', async (req, res) => {
  let claimedTransactionId = '';
  let quantityCommitted = false;
  try {
    const id = decodeURIComponent(req.params.id).trim();
    const updates = req.body;
    let auditUserName = (updates && updates.userName && String(updates.userName).trim()) || 'unknown';
    delete updates.id; // Don't allow ID change via this endpoint

    console.log('Updating item:', id, 'with updates:', Object.keys(updates));
    
    // Get current item to detect quantity changes
    const currentItem = await db.getItem(id);
    const oldQuantity = currentItem?.quantity || 0;
    const newQuantity = updates.quantity;

    // Extract action type flag (if present) and remove it from updates before saving
    const actionType = updates._actionType;
    // qty_adjust is only sent when the main admin changes on-hand gallons.
    // Older item-save requests dropped userName; still attribute those to Admin.
    if (actionType === 'qty_adjust') {
      const who = String(auditUserName || '').toLowerCase().trim();
      if (!who || who === 'unknown') auditUserName = 'Admin';
    }
    const quantityChange = updates._quantityChange;
    const transactionId =
      updates._transactionId != null
        ? String(updates._transactionId).trim()
        : '';
    const lotDateProvided = Object.prototype.hasOwnProperty.call(updates, 'lot_date');
    if (lotDateProvided) {
      const lotRaw = updates.lot_date;
      const lot =
        lotRaw != null && String(lotRaw).trim() !== ""
          ? String(lotRaw).trim()
          : null;
      updates.lot_date = lot;
    }

    console.log('Extracted actionType:', actionType, 'quantityChange:', quantityChange, 'for item:', id);

    const orderIdRaw = updates._orderId;
    const poNumberRaw = updates._poNumber;
    delete updates._actionType;
    delete updates._quantityChange;
    delete updates._transactionId;
    delete updates._orderId;
    delete updates._poNumber;

    // Idempotency: claim this transaction id before mutating. If already
    // claimed, return success without changing quantity or writing another
    // audit row (client retry / offline replay after a dropped response).
    if (transactionId) {
      const claim = await db.claimTransactionId(
        transactionId,
        id,
        actionType || 'update',
        auditUserName,
      );
      if (!claim.claimed) {
        console.log('Duplicate transaction ignored:', transactionId, 'item:', id);
        return res.json({
          success: true,
          duplicate: true,
          item: currentItem,
        });
      }
      if (!claim.skipped) claimedTransactionId = transactionId;
    }

    // Custom paint/stain: clear stack location when quantity hits 0.
    if (newQuantity !== undefined) {
      const t = String(currentItem?.type || updates.type || '').toLowerCase();
      if (
        (t === 'custom_paint' || t === 'custom_stain') &&
        Number(newQuantity) <= 0
      ) {
        updates.location = '';
      }
    }

    // Backward-compatible: mirror is_mixing into legacy PO fields (if they exist in DB).
    // This makes "AP" persist even on deployments still reading po_label_*.
    if (Object.prototype.hasOwnProperty.call(updates, 'is_mixing')) {
      const v = updates.is_mixing;
      const isMixing =
        v === true || v === false
          ? v
          : v === 'true' || v === 1 || v === '1'
            ? true
            : v === 'false' || v === 0 || v === '0'
              ? false
              : null;
      if (isMixing === true || isMixing === false) {
        updates.po_label_ap = isMixing === false;
        updates.po_label_mixing = isMixing === true;
      }
    }

    const result = await db.updateItem(id, updates);
    if (result.success) {
      quantityCommitted = true;
      // AP vs mixing is persisted via boolean is_mixing (default true).
      const oldLocation = String(currentItem?.location || '').trim();
      const locationProvided = Object.prototype.hasOwnProperty.call(
        updates,
        'location',
      );
      const newLocation = locationProvided
        ? String(updates.location || '').trim()
        : oldLocation;
      const locationChanged = locationProvided && newLocation !== oldLocation;

      // Determine action type for audit log
      let auditActionType = 'update';
      const quantityChanged =
        newQuantity !== undefined &&
        oldQuantity !== undefined &&
        Number(newQuantity) !== Number(oldQuantity);
      const isMainAdmin = ['admin', 'admin123'].includes(
        String(auditUserName || '').toLowerCase().trim(),
      );
      const typedAction =
        actionType === 'check_in' ||
        actionType === 'check_out' ||
        actionType === 'receiving' ||
        actionType === 'recycled' ||
        actionType === 'location_change' ||
        actionType === 'qty_adjust';
      
      // If action type was explicitly set (check_in/check_out/receiving/recycled), use it
      if (typedAction) {
        auditActionType = actionType;
        console.log('Setting audit action to:', auditActionType, 'for item:', id);
      } else if (locationChanged && newQuantity === undefined) {
        auditActionType = 'location_change';
      } else if (isMainAdmin && quantityChanged) {
        // Main admin changing on-hand gallons means the count was off.
        auditActionType = 'qty_adjust';
      } else if (newQuantity !== undefined && oldQuantity !== undefined) {
        // Otherwise, check if this is a manual quantity adjustment
        // Manual adjustment: quantity changed but other fields might have changed too
        // (admin editing item details)
        const otherFieldsChanged = (updates.name && updates.name !== currentItem?.name) ||
                                   locationChanged ||
                                   (updates.description && updates.description !== currentItem?.description);
        
        if (quantityChanged && !otherFieldsChanged) {
          // Only quantity changed, but not explicitly check_in/check_out, so it's a manual adjustment
          auditActionType = 'update';
        }
      }
      
      // Prepare audit details (don't include _actionType or _quantityChange since we extracted them)
      const auditDetails = {};
      
      // Copy relevant fields from updates (excluding internal flags)
      Object.keys(updates).forEach(key => {
        if (key !== '_actionType' && key !== '_quantityChange' && key !== 'userName') {
          auditDetails[key] = updates[key];
        }
      });
      
      // Store quantity change amount
      if (quantityChange !== undefined) {
        auditDetails.quantityChange = quantityChange;
      } else if (newQuantity !== undefined && oldQuantity !== undefined) {
        auditDetails.quantityChange = Math.abs(newQuantity - oldQuantity);
      }
      
      // Store old and new quantities
      if (newQuantity !== undefined) {
        auditDetails.oldQuantity = oldQuantity;
        auditDetails.newQuantity = newQuantity; // Store the total quantity after this transaction
      }

      if (locationChanged) {
        auditDetails.oldLocation = oldLocation;
        auditDetails.newLocation = newLocation;
      }

      if (transactionId) {
        auditDetails.transactionId = transactionId;
      }
      if (orderIdRaw != null && String(orderIdRaw).trim() !== "") {
        const asNum = Number(orderIdRaw);
        auditDetails.orderId = Number.isFinite(asNum) ? asNum : String(orderIdRaw).trim();
      }
      if (poNumberRaw != null && String(poNumberRaw).trim() !== "") {
        auditDetails.po_number = String(poNumberRaw).trim();
      }
      if (
        auditActionType === "receiving" &&
        !auditDetails.po_number &&
        auditDetails.orderId != null
      ) {
        try {
          const order = await db.getOrderById(auditDetails.orderId);
          if (order?.po_number) {
            auditDetails.po_number = String(order.po_number).trim();
          }
        } catch (poErr) {
          console.error("Could not attach PO number to receive audit:", poErr?.message || poErr);
        }
      }
      
      console.log('Logging audit:', {
        action: auditActionType,
        itemId: id,
        quantityChange: auditDetails.quantityChange,
        newQuantity: auditDetails.newQuantity,
        oldQuantity: auditDetails.oldQuantity
      });
      
      // Log audit with appropriate action type
      await db.addAuditLog(auditActionType, id, auditUserName, auditDetails);
      if (
        lotDateProvided ||
        auditActionType === "check_out" ||
        auditActionType === "receiving" ||
        auditActionType === "recycled"
      ) {
        await db.updateRecycleDateFromLastActivity(id);
      }
      res.json(result);
    } else {
      if (claimedTransactionId) {
        try {
          await db.releaseTransactionId(claimedTransactionId);
        } catch (releaseErr) {
          console.error('Failed to release transaction id:', releaseErr);
        }
      }
      const errMsg = result?.error || 'Failed to update item';
      const status = errMsg === 'Item not found' ? 404 : 400;
      console.log('Update failed:', id, errMsg);
      res.status(status).json(result);
    }
  } catch (error) {
    console.error('Error updating item:', error);
    // Only release if quantity was never committed — otherwise keep the
    // claim so a client retry cannot double-apply the change.
    if (claimedTransactionId && !quantityCommitted) {
      try {
        await db.releaseTransactionId(claimedTransactionId);
      } catch (_) {
        // ignore
      }
    }
    if (error && error.code === '23505') {
      return res.status(400).json({
        success: false,
        error: 'Update conflicts with an existing item.',
      });
    }
    res.status(500).json({ success: false, error: 'Failed to update item' });
  }
});

// Delete item (userName from body or query - some clients don't send DELETE body)
app.delete('/api/items/:id', async (req, res) => {
  try {
    const id = decodeURIComponent(req.params.id);
    const userName = req.body?.userName || req.query?.userName || 'unknown';

    const item = await db.getItem(id);
    if (!item) {
      return res.status(404).json({ success: false, error: 'Item not found' });
    }

    const oldQuantity = item.quantity || 0;
    const result = await db.deleteItem(id);

    if (result && result.success) {
      await db.addAuditLog('delete', id, userName, {
        itemId: id,
        name: item.name,
        oldQuantity,
        newQuantity: 0,
      });
      return res.json({ success: true });
    }
    res.status(404).json({ success: false, error: 'Item not found' });
  } catch (error) {
    console.error('Error deleting item:', error);
    res.status(500).json({ success: false, error: 'Failed to delete item' });
  }
});

// Update item ID (admin only)
app.post('/api/items/:id/change-id', async (req, res) => {
  try {
    // Decode the ID from URL
    const oldId = decodeURIComponent(req.params.id);
    const { newId, userName } = req.body;
    
    console.log('Changing item ID from:', oldId, 'to:', newId);
    const result = await db.updateItemId(oldId, newId);
    if (result.success) {
      // Log audit
      await db.addAuditLog('change_id', oldId, userName || 'unknown', {
        oldId,
        newId
      });
      res.json(result);
    } else {
      res.status(400).json(result);
    }
  } catch (error) {
    console.error('Error changing item ID:', error);
    res.status(500).json({ error: 'Failed to change item ID' });
  }
});

// Get next ID number and formatted (custom or default)
app.get('/api/settings/next-id', async (req, res) => {
  try {
    const nextId = await db.getNextIdNumber();
    const nextIdFormatted = await db.getSetting('next_id_value');
    res.json({ nextId, nextIdFormatted: nextIdFormatted || null });
  } catch (error) {
    console.error('Error fetching next ID:', error);
    res.status(500).json({ error: 'Failed to fetch next ID' });
  }
});

// Set next ID number or custom string (admin only)
app.post('/api/settings/next-id', async (req, res) => {
  try {
    const { nextId, userName } = req.body;
    const isNumber = typeof nextId === 'number' || (typeof nextId === 'string' && /^\d+$/.test(nextId.trim()));
    if (isNumber) {
      const num = typeof nextId === 'number' ? nextId : parseInt(nextId, 10);
      if (isNaN(num) || num < 1) {
        return res.status(400).json({ success: false, error: 'Next ID must be a positive number or any non-empty string.' });
      }
      await db.setNextIdNumber(num);
    } else {
      const str = (nextId ?? '').toString().trim();
      if (!str) {
        return res.status(400).json({ success: false, error: 'Next ID cannot be empty.' });
      }
      await db.setSetting('next_id_value', str);
    }
    await db.addAuditLog('set_next_id', null, userName || 'unknown', { nextId: isNumber ? (typeof nextId === 'number' ? nextId : parseInt(nextId, 10)) : nextId });
    res.json({ success: true });
  } catch (error) {
    console.error('Error setting next ID:', error);
    res.status(500).json({ error: 'Failed to set next ID' });
  }
});

// Get minimum quantity (low stock threshold)
app.get('/api/settings/min-quantity', async (req, res) => {
  try {
    const value = await db.getSetting('min_quantity');
    const minQuantity = value != null ? parseInt(value, 10) : 30;
    res.json({ minQuantity: isNaN(minQuantity) ? 30 : minQuantity });
  } catch (error) {
    console.error('Error fetching min quantity:', error);
    res.status(500).json({ error: 'Failed to fetch min quantity' });
  }
});

// Set minimum quantity (admin only)
app.post('/api/settings/min-quantity', async (req, res) => {
  try {
    const { minQuantity, userName } = req.body;
    const num = typeof minQuantity === 'number' ? minQuantity : parseInt(String(minQuantity), 10);
    if (isNaN(num) || num < 0) {
      return res.status(400).json({ success: false, error: 'Minimum quantity must be 0 or greater.' });
    }
    await db.setSetting('min_quantity', num);
    await db.addAuditLog('set_min_quantity', null, userName || 'unknown', { minQuantity: num });
    res.json({ success: true });
  } catch (error) {
    console.error('Error setting min quantity:', error);
    res.status(500).json({ error: 'Failed to set min quantity' });
  }
});

// Get material usage overtime setting (applies to day/swing shift times)
app.get('/api/settings/overtime', async (req, res) => {
  try {
    const value = await db.getSetting('material_usage_overtime');
    res.json({ overtime: value === 'true' });
  } catch (error) {
    console.error('Error fetching overtime setting:', error);
    res.status(500).json({ error: 'Failed to fetch overtime setting' });
  }
});

// Set material usage overtime (admin; applies to all users)
app.post('/api/settings/overtime', async (req, res) => {
  try {
    const { overtime } = req.body;
    const enabled = overtime === true || String(overtime).toLowerCase() === 'true';
    await db.setSetting('material_usage_overtime', enabled ? 'true' : 'false');
    res.json({ success: true, overtime: enabled });
  } catch (error) {
    console.error('Error setting overtime:', error);
    res.status(500).json({ error: 'Failed to set overtime' });
  }
});

// Get global paint external code suffix (used to derive bucket barcodes)
app.get('/api/settings/paint-external-suffix', async (req, res) => {
  try {
    const value = await db.getSetting('paint_external_suffix');
    res.json({ suffix: value != null ? String(value) : '' });
  } catch (error) {
    console.error('Error fetching paint external suffix:', error);
    res.status(500).json({ error: 'Failed to fetch paint external suffix' });
  }
});

// Set global paint external code suffix (admin only)
app.post('/api/settings/paint-external-suffix', async (req, res) => {
  try {
    const { suffix, userName } = req.body || {};
    const raw = (suffix ?? '').toString().trim();
    // Allow empty to clear; otherwise keep as-is (can be hyphens/digits/etc.)
    await db.setSetting('paint_external_suffix', raw);
    await db.addAuditLog('set_paint_suffix', null, userName || 'unknown', {
      suffix: raw,
    });
    res.json({ success: true, suffix: raw });
  } catch (error) {
    console.error('Error setting paint external suffix:', error);
    res.status(500).json({ error: 'Failed to set paint external suffix' });
  }
});

const WASTE_PRICE_DB_KEYS = {
  paint: 'waste_price_paint',
  clear_toner: 'waste_price_clear',
  primer: 'waste_price_primer',
  acetone: 'waste_price_acetone',
};

function parseWastePriceSettingValue(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

app.get('/api/settings/waste-prices', async (req, res) => {
  try {
    const out = {};
    for (const [field, dbKey] of Object.entries(WASTE_PRICE_DB_KEYS)) {
      const raw = await db.getSetting(dbKey);
      out[field] = parseWastePriceSettingValue(raw);
    }
    res.json(out);
  } catch (error) {
    console.error('Error fetching waste prices:', error);
    res.status(500).json({ error: 'Failed to fetch waste prices' });
  }
});

app.post('/api/settings/waste-prices', async (req, res) => {
  try {
    const body = req.body || {};
    const userName = body.userName || 'unknown';
    const saved = {};
    for (const [field, dbKey] of Object.entries(WASTE_PRICE_DB_KEYS)) {
      if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
      const raw = body[field];
      const empty =
        raw == null ||
        (typeof raw === 'string' && raw.trim() === '');
      if (empty) {
        await db.setSetting(dbKey, '');
        saved[field] = null;
      } else {
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0) {
          return res.status(400).json({
            error: `${field} must be a number >= 0 or empty to clear`,
          });
        }
        await db.setSetting(dbKey, String(n));
        saved[field] = n;
      }
    }
    await db.addAuditLog('set_waste_prices', null, userName, saved);
    res.json({ success: true, ...saved });
  } catch (error) {
    console.error('Error setting waste prices:', error);
    res.status(500).json({ error: 'Failed to set waste prices' });
  }
});

app.get('/api/reports/summary', async (req, res) => {
  try {
    const fromDate = (req.query.from && String(req.query.from).trim()) || null;
    const toDate = (req.query.to && String(req.query.to).trim()) || null;
    const groupBy =
      req.query.groupBy === 'month'
        ? 'month'
        : req.query.groupBy === 'day'
          ? 'day'
          : req.query.groupBy === 'year'
            ? 'year'
            : req.query.groupBy === 'lifetime'
              ? 'lifetime'
              : 'week';
    const summary = await db.getReportsSummary(fromDate, toDate, groupBy);
    res.json(summary);
  } catch (error) {
    console.error('Error fetching reports summary:', error);
    res.status(500).json({ error: 'Failed to fetch reports summary' });
  }
});

app.get('/api/reports/item-activity', async (req, res) => {
  try {
    const fromDate = (req.query.from && String(req.query.from).trim()) || null;
    const toDate = (req.query.to && String(req.query.to).trim()) || null;
    const rows = await db.getReportsItemActivity(fromDate, toDate);
    res.json(rows);
  } catch (error) {
    console.error('Error fetching reports item activity:', error);
    res.status(500).json({ error: 'Failed to fetch item activity' });
  }
});

app.get('/api/reports/custom-colors', async (req, res) => {
  try {
    const fromDate = (req.query.from && String(req.query.from).trim()) || null;
    const toDate = (req.query.to && String(req.query.to).trim()) || null;
    const groupBy =
      req.query.groupBy === 'month'
        ? 'month'
        : req.query.groupBy === 'year'
          ? 'year'
          : req.query.groupBy === 'lifetime'
            ? 'lifetime'
            : 'week';
    const report = await db.getCustomColorsOrderReport(fromDate, toDate, groupBy);
    res.json(report);
  } catch (error) {
    console.error('Error fetching custom colors report:', error);
    res.status(500).json({ error: 'Failed to fetch custom colors report' });
  }
});

// Record user login (client calls on sign-in)
app.post('/api/login-log', async (req, res) => {
  try {
    const userName = (req.body && req.body.userName && String(req.body.userName).trim()) || '';
    if (!userName) {
      return res.status(400).json({ error: 'userName required' });
    }
    const result = await db.addLoginLog(userName);
    res.json(result);
  } catch (error) {
    console.error('Error recording login:', error);
    res.status(500).json({ error: 'Failed to record login' });
  }
});

// Login history for admin settings
app.get('/api/login-log', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit || '500', 10) || 500, 2000);
    const logs = await db.getLoginLogs(limit);
    res.json(logs);
  } catch (error) {
    console.error('Error fetching login logs:', error);
    res.status(500).json({ error: 'Failed to fetch login logs' });
  }
});

// App user accounts (dropdown login + quick password)
app.get('/api/users', async (req, res) => {
  try {
    const users = await db.listAppUsers();
    res.json(users);
  } catch (error) {
    console.error('Error listing users:', error);
    res.status(500).json({ error: 'Failed to list users' });
  }
});

app.get('/api/users/:userName/activity', async (req, res) => {
  try {
    const userName = decodeURIComponent(req.params.userName || '').trim();
    if (!userName) {
      return res.status(400).json({ error: 'userName required' });
    }
    const range = req.query.range != null ? String(req.query.range) : 'week';
    const q = req.query.q != null ? String(req.query.q) : '';
    const limit =
      req.query.limit != null ? parseInt(req.query.limit, 10) : 400;
    const result = await db.getUserActivity({ userName, range, q, limit });
    res.json(result);
  } catch (error) {
    console.error('Error fetching user activity:', error);
    res.status(500).json({ error: 'Failed to fetch user activity' });
  }
});

app.post('/api/users', async (req, res) => {
  try {
    const userName = req.body?.userName ?? req.body?.user_name;
    // New accounts always start with the default password; first login forces a change.
    const password = "password";
    const role = req.body?.role;
    const result = await db.createAppUser(userName, password, role);
    if (!result.success) {
      return res.status(400).json({ error: result.error || 'Failed to create user' });
    }
    res.json(result);
  } catch (error) {
    console.error('Error creating user:', error);
    res.status(500).json({ error: 'Failed to create user' });
  }
});

app.post('/api/users/login', async (req, res) => {
  try {
    const userName = req.body?.userName ?? req.body?.user_name;
    const password = req.body?.password;
    const result = await db.authenticateAppUser(userName, password);
    if (!result.success) {
      return res.status(401).json({ error: result.error || 'Login failed' });
    }
    const stainStore = require('./stainFormulasStore');
    const token = await stainStore.createSession(
      db.pool,
      result.user.user_name,
      result.user.role,
    );
    res.json({ ...result, token });
  } catch (error) {
    console.error('Error authenticating user:', error);
    res.status(500).json({ error: 'Failed to authenticate' });
  }
});

app.post('/api/users/change-password', async (req, res) => {
  try {
    const userName = req.body?.userName ?? req.body?.user_name;
    const password = req.body?.password ?? req.body?.newPassword;
    const result = await db.changeAppUserPassword(userName, password);
    if (!result.success) {
      return res.status(400).json({ error: result.error || 'Failed to change password' });
    }
    const stainStore = require('./stainFormulasStore');
    const token = await stainStore.createSession(
      db.pool,
      result.user.user_name,
      result.user.role,
    );
    res.json({ ...result, token });
  } catch (error) {
    console.error('Error changing password:', error);
    res.status(500).json({ error: 'Failed to change password' });
  }
});

app.post('/api/users/:userName/role', async (req, res) => {
  try {
    const stainStore = require('./stainFormulasStore');
    const header = req.get('authorization') || '';
    const token = header.replace(/^Bearer\s+/i, '').trim();
    const session = await stainStore.getSession(db.pool, token);
    if (!session || session.role !== 'admin') {
      return res.status(403).json({ error: 'Admin sign-in required.' });
    }
    const result = await db.updateAppUserRole(req.params.userName, req.body?.role);
    if (!result.success) {
      return res.status(400).json({ error: result.error || 'Failed to update role' });
    }
    res.json(result);
  } catch (error) {
    console.error('Error updating user role:', error);
    res.status(500).json({ error: 'Failed to update role' });
  }
});

app.post('/api/users/:userName/reset-password', async (req, res) => {
  try {
    const result = await db.resetAppUserPassword(req.params.userName);
    if (!result.success) {
      return res.status(400).json({ error: result.error || 'Failed to reset password' });
    }
    res.json(result);
  } catch (error) {
    console.error('Error resetting password:', error);
    res.status(500).json({ error: 'Failed to reset password' });
  }
});

app.delete('/api/users/:userName', async (req, res) => {
  try {
    const result = await db.deleteAppUser(req.params.userName);
    if (!result.success) {
      return res.status(400).json({ error: result.error || 'Failed to delete user' });
    }
    res.json(result);
  } catch (error) {
    console.error('Error deleting user:', error);
    res.status(500).json({ error: 'Failed to delete user' });
  }
});

// Get audit logs (all transactions are stored in audit_log; limit only affects how many are returned per request)
app.get('/api/audit', async (req, res) => {
  try {
    const itemId =
      (req.query.itemId && String(req.query.itemId).trim()) ||
      (req.query.item_id && String(req.query.item_id).trim()) ||
      null;
    const cap = itemId ? 20000 : 2000;
    const limit = Math.min(parseInt(req.query.limit || '500', 10) || 500, cap);
    const logs = await db.getAuditLogs(limit, itemId);
    res.json(logs);
  } catch (error) {
    console.error('Error fetching audit logs:', error);
    res.status(500).json({ error: 'Failed to fetch audit logs' });
  }
});

// --- Waste tracking (VOC) ---
app.get('/api/waste-tracking', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit || '100', 10) || 100, 2000);
    const rows = await db.getWasteTracking(limit);
    res.json(rows);
  } catch (error) {
    console.error('Error fetching waste tracking:', error);
    res.status(500).json({ error: 'Failed to fetch waste tracking' });
  }
});

app.post('/api/waste-tracking', async (req, res) => {
  try {
    const body = req.body || {};
    const result = await db.addWasteTracking({
      entry_date: body.entry_date,
      user_name: body.user_name,
      paint_inches: body.paint_inches,
      clear_toner_inches: body.clear_toner_inches,
      primer_inches: body.primer_inches,
      acetone_inches: body.acetone_inches,
      paint_gallons: body.paint_gallons,
      clear_toner_gallons: body.clear_toner_gallons,
      primer_gallons: body.primer_gallons,
      acetone_gallons: body.acetone_gallons,
    });
    if (!result.success) {
      return res.status(400).json(result);
    }

    // Email not configured yet — save only; admin gets an in-app alert.
    res.json({
      ...result,
      email: { success: false, skipped: true },
    });
  } catch (error) {
    console.error('Error creating waste tracking:', error);
    res.status(500).json({ error: 'Failed to create waste tracking entry' });
  }
});

app.get('/api/waste-tracking/unread-count', async (req, res) => {
  try {
    const count = await db.getWasteTrackingUnreadCount();
    res.json({ count });
  } catch (error) {
    console.error('Error fetching waste unread count:', error);
    res.status(500).json({ error: 'Failed to fetch unread count' });
  }
});

app.post('/api/waste-tracking/mark-seen', async (req, res) => {
  try {
    const result = await db.markWasteTrackingSeen();
    res.json(result);
  } catch (error) {
    console.error('Error marking waste seen:', error);
    res.status(500).json({ error: 'Failed to mark waste entries seen' });
  }
});

app.delete('/api/waste-tracking/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ success: false, error: 'Invalid entry ID' });
    }
    const result = await db.deleteWasteTracking(id);
    if (!result.success) {
      return res.status(result.error === 'Entry not found' ? 404 : 400).json(result);
    }
    res.json(result);
  } catch (error) {
    console.error('Error deleting waste tracking:', error);
    res.status(500).json({ error: 'Failed to delete waste tracking entry' });
  }
});

app.put('/api/waste-tracking/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ success: false, error: 'Invalid entry ID' });
    }
    const body = req.body || {};
    const result = await db.updateWasteTracking(id, body);
    if (!result.success) {
      return res.status(result.error === 'Entry not found' ? 404 : 400).json(result);
    }
    res.json(result);
  } catch (error) {
    console.error('Error updating waste tracking:', error);
    res.status(500).json({ error: 'Failed to update waste tracking entry' });
  }
});

// --- Lineup (line load estimates) ---
app.get('/api/lineup', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit || '100', 10) || 100, 500);
    const userName = req.query.userName ? String(req.query.userName) : '';
    const rows = await db.getLineup(limit, userName);
    res.json(rows);
  } catch (error) {
    console.error('Error fetching lineup:', error);
    res.status(500).json({ error: 'Failed to fetch lineup' });
  }
});

app.get('/api/lineup/latest', async (req, res) => {
  try {
    const row = await db.getLatestLineup();
    res.json(row || null);
  } catch (error) {
    console.error('Error fetching latest lineup:', error);
    res.status(500).json({ error: 'Failed to fetch latest lineup' });
  }
});

app.post('/api/lineup', async (req, res) => {
  try {
    const body = req.body || {};
    const result = await db.addLineup({
      job_name: body.job_name,
      color_name: body.color_name,
      material_type: body.material_type,
      item_id: body.item_id,
      item_type: body.item_type,
      cars_qty: body.cars_qty,
      laps: body.laps,
      cart_number: body.cart_number,
      user_name: body.user_name,
    });
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.json(result);
  } catch (error) {
    console.error('Error creating lineup:', error);
    res.status(500).json({ error: 'Failed to create lineup entry' });
  }
});

app.put('/api/lineup/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ success: false, error: 'Invalid entry ID' });
    }
    const body = req.body || {};
    const requestingUser = body.user_name || body.requesting_user || '';
    const result = await db.updateLineup(id, body, requestingUser);
    if (!result.success) {
      const status =
        result.error === 'Entry not found'
          ? 404
          : result.error && result.error.includes('Only the person')
            ? 403
            : 400;
      return res.status(status).json(result);
    }
    res.json(result);
  } catch (error) {
    console.error('Error updating lineup:', error);
    res.status(500).json({ error: 'Failed to update lineup entry' });
  }
});

app.delete('/api/lineup/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ success: false, error: 'Invalid entry ID' });
    }
    const requestingUser =
      (req.query.userName && String(req.query.userName)) ||
      (req.body && (req.body.user_name || req.body.requesting_user)) ||
      '';
    const result = await db.deleteLineup(id, requestingUser);
    if (!result.success) {
      const status =
        result.error === 'Entry not found'
          ? 404
          : result.error && result.error.includes('Only the person')
            ? 403
            : 400;
      return res.status(status).json(result);
    }
    res.json(result);
  } catch (error) {
    console.error('Error deleting lineup:', error);
    res.status(500).json({ error: 'Failed to delete lineup entry' });
  }
});

app.put('/api/lineup/:id/mixed', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ success: false, error: 'Invalid entry ID' });
    }
    const body = req.body || {};
    const userName = body.user_name || body.userName || '';
    const mixed = body.mixed !== false && body.mixed !== 'false' && body.mixed !== 0;
    const result = await db.setLineupMixed(id, userName, mixed);
    if (!result.success) {
      const status = result.error === 'Entry not found' ? 404 : 400;
      return res.status(status).json(result);
    }
    res.json(result);
  } catch (error) {
    console.error('Error updating lineup mixed state:', error);
    res.status(500).json({ error: 'Failed to update mixed state' });
  }
});

// --- Material usage (admin, air quality reporting) ---
app.get('/api/material-usage', async (req, res) => {
  try {
    const booth = req.query.booth || null;
    const fromDate = (req.query.from && String(req.query.from).trim()) || null;
    const toDate = (req.query.to && String(req.query.to).trim()) || null;
    const excludeAdmin = req.query.excludeAdmin === 'true' || req.query.excludeAdmin === '1';
    const itemId =
      (req.query.item_id && String(req.query.item_id).trim()) ||
      (req.query.itemId && String(req.query.itemId).trim()) ||
      null;
    const colorName =
      (req.query.color_name && String(req.query.color_name).trim()) ||
      (req.query.colorName && String(req.query.colorName).trim()) ||
      null;
    const cap = itemId || colorName ? 20000 : 2000;
    const limit = Math.min(parseInt(req.query.limit || '500', 10) || 500, cap);
    const rows = await db.getMaterialUsage(booth, limit, fromDate, toDate, excludeAdmin, {
      itemId,
      colorName,
    });
    res.json(rows);
  } catch (error) {
    console.error('Error fetching material usage:', error);
    res.status(500).json({ error: 'Failed to fetch material usage' });
  }
});

/** Months / years that have material-usage qty (for Settings export pickers). */
app.get('/api/material-usage/export-periods', async (req, res) => {
  try {
    const periods = await db.getMaterialUsageExportPeriods();
    res.json(periods);
  } catch (error) {
    console.error('Error fetching material usage export periods:', error);
    res.status(500).json({ error: 'Failed to fetch export periods' });
  }
});

app.post('/api/material-usage', async (req, res) => {
  try {
    const body = req.body || {};
    const result = await db.addMaterialUsage({
      entry_date: body.entry_date,
      entry_time: body.entry_time,
      job_name: body.job_name,
      item_id: body.item_id,
      color_name: body.color_name,
      material_type: body.material_type,
      qty_gallons: body.qty_gallons,
      catalyst_gallons: body.catalyst_gallons,
      catalyst_oz: body.catalyst_oz,
      catalyzed_confirmed: body.catalyzed_confirmed === true,
      booth: body.booth,
      user_name: body.user_name || 'unknown',
      cup_gun: body.cup_gun === true,
    });
    res.json(result);
  } catch (error) {
    console.error('Error creating material usage:', error);
    res.status(500).json({ error: 'Failed to create material usage' });
  }
});

app.patch('/api/material-usage/:id/catalyzed', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Invalid id' });
    }
    const confirmed = Boolean(req.body && req.body.catalyzed);
    const result = await db.updateMaterialUsageCatalyzed(id, confirmed);
    if (!result.success) return res.status(404).json(result);
    res.json(result);
  } catch (error) {
    console.error('Error updating material usage catalyzed:', error);
    res.status(500).json({ error: 'Failed to update' });
  }
});

app.put('/api/material-usage/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Invalid id' });
    }
    const body = req.body || {};
    const result = await db.updateMaterialUsage(
      id,
      {
        entry_date: body.entry_date,
        entry_time: body.entry_time,
        job_name: body.job_name,
        item_id: body.item_id,
        color_name: body.color_name,
        material_type: body.material_type,
        qty_gallons: body.qty_gallons,
        catalyst_gallons: body.catalyst_gallons,
        catalyst_oz: body.catalyst_oz,
        catalyzed_confirmed: body.catalyzed_confirmed === true,
        booth: body.booth,
        user_name: body.user_name || 'unknown',
        cup_gun: body.cup_gun === true,
      },
      {
        requestingUser: body.requesting_user || body.requestingUser || '',
        isAdmin: body.is_admin === true || body.isAdmin === true,
      },
    );
    if (!result.success) {
      const status =
        result.status ||
        (result.error === 'Not found' ? 404 : 400);
      return res.status(status).json(result);
    }
    res.json(result);
  } catch (error) {
    console.error('Error updating material usage:', error);
    res.status(500).json({ error: 'Failed to update material usage' });
  }
});

app.delete('/api/material-usage/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ success: false, error: 'Invalid entry ID' });
    }
    const result = await db.deleteMaterialUsage(id);
    if (!result.success) {
      return res.status(result.error === 'Entry not found' ? 404 : 400).json(result);
    }
    res.json(result);
  } catch (error) {
    console.error('Error deleting material usage:', error);
    res.status(500).json({ error: 'Failed to delete material usage' });
  }
});

// --- Upcoming orders (admin use) ---
app.get('/api/orders', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit || '100', 10) || 100, 500);
    const orders = await db.getOrders(limit);
    res.json(orders);
  } catch (error) {
    console.error('Error fetching orders:', error);
    res.status(500).json({ error: 'Failed to fetch orders' });
  }
});

app.get('/api/orders/on-order-summary', async (req, res) => {
  try {
    const summary = await db.getOnOrderSummary();
    res.json(summary);
  } catch (error) {
    console.error('Error fetching on-order summary:', error);
    res.status(500).json({ error: 'Failed to fetch on-order summary' });
  }
});

app.get('/api/orders/back-order-count', async (req, res) => {
  try {
    const count = await db.getBackOrderCount();
    res.json({ count });
  } catch (error) {
    console.error('Error fetching back order count:', error);
    res.status(500).json({ error: 'Failed to fetch back order count' });
  }
});

app.get('/api/orders/late-order-count', async (req, res) => {
  try {
    const count = await db.getLateOrderCount();
    res.json({ count });
  } catch (error) {
    console.error('Error fetching late order count:', error);
    res.status(500).json({ error: 'Failed to fetch late order count' });
  }
});

app.post('/api/orders', async (req, res) => {
  const body = req.body || {};
  console.log('[Orders] POST /api/orders received. Body keys:', Object.keys(body), 'po_number:', body.po_number, 'lines count:', Array.isArray(body.lines) ? body.lines.length : 0);
  try {
    const po_number = (body.po_number != null ? String(body.po_number).trim() : '') || '';
    const lead_time_days = body.lead_time_days;
    const lines = Array.isArray(body.lines) ? body.lines : [];
    const userName = body.userName || null;
    const placed_at = body.placed_at || null;
    const order = await db.createOrder(
      po_number,
      lead_time_days,
      lines,
      userName,
      placed_at,
    );
    console.log('[Orders] Created order id:', order?.id);
    res.json(order);
  } catch (error) {
    console.error('Error creating order:', error);
    res.status(500).json({ error: 'Failed to create order', detail: error.message });
  }
});

app.put('/api/orders/:id', async (req, res) => {
  const body = req.body || {};
  console.log('[Orders] PUT /api/orders/' + req.params.id + ' received. Body keys:', Object.keys(body));
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id) || id < 1) return res.status(400).json({ success: false, error: 'Invalid order ID' });
    const po_number = (body.po_number != null ? String(body.po_number).trim() : '') || '';
    const lead_time_days = body.lead_time_days;
    const lines = Array.isArray(body.lines) ? body.lines : [];
    const placed_at = body.placed_at || null;
    const result = await db.updateOrder(id, po_number, lead_time_days, lines, placed_at);
    if (!result.success) return res.status(result.error === 'Order not found' ? 404 : 400).json(result);
    console.log('[Orders] Updated order id:', id);
    res.json(result);
  } catch (error) {
    console.error('Error updating order:', error);
    res.status(500).json({ error: 'Failed to update order', detail: error.message });
  }
});

app.patch('/api/orders/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ success: false, error: 'Invalid order ID' });
    const { status } = req.body;
    if (!status) return res.status(400).json({ success: false, error: 'status is required' });
    const result = await db.updateOrderStatus(id, status);
    if (!result.success) return res.status(404).json(result);
    res.json(result);
  } catch (error) {
    console.error('Error updating order:', error);
    res.status(500).json({ error: 'Failed to update order' });
  }
});

app.post('/api/orders/:id/receive', async (req, res) => {
  try {
    const orderId = parseInt(req.params.id, 10);
    if (isNaN(orderId)) return res.status(400).json({ success: false, error: 'Invalid order ID' });
    const { itemId, quantity } = req.body;
    if (!itemId || quantity == null) return res.status(400).json({ success: false, error: 'itemId and quantity are required' });
    const receiveQty = Math.max(0, Math.round(parseFloat(quantity) * 4) / 4 || 0);
    if (receiveQty <= 0) return res.status(400).json({ success: false, error: 'Quantity must be greater than 0' });
    const result = await db.receiveOrderLine(orderId, String(itemId).trim(), receiveQty);
    if (!result.success) return res.status(result.error === 'Order not found' ? 404 : 400).json(result);
    res.json(result);
  } catch (error) {
    console.error('Error receiving order line:', error);
    res.status(500).json({ error: 'Failed to receive order line' });
  }
});

app.put('/api/orders/:id/received-lines', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id) || id < 1) return res.status(400).json({ success: false, error: 'Invalid order ID' });
    const lines = Array.isArray(req.body.lines) ? req.body.lines : [];
    const result = await db.updateOrderReceivedLines(id, lines);
    if (!result.success) return res.status(result.error === 'Order not found' ? 404 : 400).json(result);
    res.json(result);
  } catch (error) {
    console.error('Error updating order received lines:', error);
    res.status(500).json({ error: 'Failed to update received quantities' });
  }
});

const handleDeleteOrder = async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id) || id < 1) return res.status(400).json({ success: false, error: 'Invalid order ID' });
    const result = await db.deleteOrder(id);
    if (!result.success) return res.status(result.error === 'Order not found' ? 404 : 400).json(result);
    console.log('[Orders] Deleted order id:', id);
    res.json(result);
  } catch (error) {
    console.error('Error deleting order:', error);
    res.status(500).json({ error: 'Failed to delete order', detail: error.message });
  }
};

// POST preferred: some hosts/proxies return 404 for DELETE even when the app supports it.
app.post('/api/orders/:id/delete', handleDeleteOrder);
app.delete('/api/orders/:id', handleDeleteOrder);

// Root route - helpful info
app.get('/', (req, res) => {
  res.json({ 
    message: 'CURE API',
    version: '1.0.0',
    orders: true,
    endpoints: {
      health: '/api/health',
      items: '/api/items',
      orders: '/api/orders',
      'orders: delete (POST)': '/api/orders/:id/delete',
      audit: '/api/audit'
    }
  });
});

// The update endpoint reads version.js and release-notes.json from the same
// checkout. Deploy the server even for UI-only changes. Already-open clients
// poll /api/app-version and cannot see a new web bundle through that URL alone.
function readClientAppBuild() {
  try {
    const filePath = path.join(__dirname, '..', 'version.js');
    const txt = fs.readFileSync(filePath, 'utf8');
    const m = txt.match(/build:\s*(\d+)/);
    const n = m ? parseInt(m[1], 10) : 0;
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

function readReleaseChanges() {
  try {
    const filePath = path.join(__dirname, '..', 'release-notes.json');
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(data?.changes)
      ? data.changes
          .map((line) => String(line || '').trim())
          .filter((line) => line && !/^admin\b/i.test(line))
      : [];
  } catch {
    return [];
  }
}

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    build: readClientAppBuild(),
  });
});

app.get('/api/app-version', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    build: readClientAppBuild(),
    changes: readReleaseChanges(),
  });
});

// Helper function to generate Excel file
async function generateExcelExport() {
  if (!XLSX) {
    throw new Error('Excel export library not installed. Please run: cd server && npm install');
  }
  try {
    const items = await db.getAllItems();
    
    // Prepare data for Excel (without Created At and Updated At)
    const excelData = items.map(item => ({
      'Paint ID': item.id || 'N/A',
      'Color Name': item.name || 'Unnamed',
      'Quantity (gal)': item.quantity || 0,
      'Location': item.location || '',
      'Description': item.description || '',
      'Last Scanned': item.lastScanned ? new Date(item.lastScanned).toLocaleString('en-US') : 'Never',
      'Last Scanned By': item.lastScannedBy || 'N/A',
    }));

    // Create workbook and worksheet
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(excelData);
    
    // Set column widths
    ws['!cols'] = [
      { wch: 15 }, // Paint ID
      { wch: 25 }, // Color Name
      { wch: 15 }, // Quantity
      { wch: 20 }, // Location
      { wch: 30 }, // Description
      { wch: 20 }, // Last Scanned
      { wch: 18 }, // Last Scanned By
    ];

    // Make header row (row 1) bold
    const range = XLSX.utils.decode_range(ws['!ref']);
    for (let col = range.s.c; col <= range.e.c; col++) {
      const cellAddress = XLSX.utils.encode_cell({ r: 0, c: col });
      if (!ws[cellAddress]) continue;
      
      // Set cell style to bold
      ws[cellAddress].s = {
        font: { bold: true }
      };
    }

    XLSX.utils.book_append_sheet(wb, ws, 'Inventory');
    
    // Generate buffer
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    
    return buffer;
  } catch (error) {
    console.error('Error generating Excel export:', error);
    throw error;
  }
}

// Material usage Excel export (date range required)
async function generateMaterialUsageExcel(fromDate, toDate) {
  if (!XLSX) {
    throw new Error('Excel export library not installed. Please run: cd server && npm install');
  }
  if (!fromDate || !toDate || String(fromDate).trim() === '' || String(toDate).trim() === '') {
    throw new Error('from and to date parameters are required (YYYY-MM-DD)');
  }
  const rows = await db.getMaterialUsage(null, 50000, String(fromDate).trim(), String(toDate).trim(), true);
  const excelData = rows.map((row) => ({
    Date: row.entry_date || '',
    Time: row.entry_time || '',
    Job: row.job_name || '',
    'Material Type': row.material_type || '',
    'Paint ID': row.item_id || '',
    Color: row.color_name || '',
    'Qty (gal)': row.qty_gallons != null ? row.qty_gallons : '',
    'Catalyst (oz)': row.catalyst_oz != null ? row.catalyst_oz : '',
    Booth: row.booth || '',
    User: String(row.user_name || "").trim().toLowerCase() === "admin123" ? "ADMIN" : (row.user_name || ""),
  }));
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(excelData);
  ws['!cols'] = [
    { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 14 }, { wch: 16 }, { wch: 24 }, { wch: 12 }, { wch: 14 }, { wch: 12 }, { wch: 16 },
  ];
  const range = XLSX.utils.decode_range(ws['!ref']);
  for (let col = range.s.c; col <= range.e.c; col++) {
    const cellAddress = XLSX.utils.encode_cell({ r: 0, c: col });
    if (!ws[cellAddress]) continue;
    ws[cellAddress].s = { font: { bold: true } };
  }
  XLSX.utils.book_append_sheet(wb, ws, 'Material Usage');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

// Export Excel file endpoint (download)
app.get('/api/export/excel', async (req, res) => {
  try {
    const buffer = await generateExcelExport();
    const filename = `paint-inventory-${new Date().toISOString().split('T')[0]}.xlsx`;
    
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (error) {
    console.error('Error exporting Excel:', error);
    res.status(500).json({ error: 'Failed to export Excel file', details: error.message });
  }
});

// Material usage Excel export (admin; date range required)
app.get('/api/export/material-usage/excel', async (req, res) => {
  try {
    const fromDate = req.query.from && String(req.query.from).trim();
    const toDate = req.query.to && String(req.query.to).trim();
    if (!fromDate || !toDate) {
      return res.status(400).json({ error: 'Query parameters from and to (YYYY-MM-DD) are required' });
    }
    const buffer = await generateMaterialUsageExcel(fromDate, toDate);
    const filename = `material-usage-${fromDate}-to-${toDate}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (error) {
    console.error('Error exporting material usage Excel:', error);
    res.status(500).json({ error: 'Failed to export material usage Excel', details: error.message });
  }
});

// Save Excel file to disk endpoint
app.post('/api/export/save', async (req, res) => {
  if (!XLSX) {
    return res.status(500).json({ error: 'Excel export library not installed. Please run: cd server && npm install' });
  }
  try {
    const EXPORT_DIR = path.join(__dirname, 'exports');
    if (!fs.existsSync(EXPORT_DIR)) {
      fs.mkdirSync(EXPORT_DIR, { recursive: true });
    }
    
    const buffer = await generateExcelExport();
    const filename = `paint-inventory-${new Date().toISOString().split('T')[0]}.xlsx`;
    const filepath = path.join(EXPORT_DIR, filename);
    
    fs.writeFileSync(filepath, buffer);
    console.log(`Excel export saved to: ${filepath}`);
    res.json({ success: true, message: 'Excel file saved successfully', filepath });
  } catch (error) {
    console.error('Error saving Excel:', error);
    res.status(500).json({ error: 'Failed to save Excel file', details: error.message });
  }
});

// Low-stock alert email (standard users → purchasing)
app.post('/api/notifications/low-stock-alert', async (req, res) => {
  try {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const requestedBy = String(req.body?.requestedBy || '').trim() || 'unknown';
    if (items.length === 0) {
      return res.status(400).json({ error: 'No items to report' });
    }
    const result = await sendLowStockAlertEmail({ items, requestedBy });
    if (result.success) {
      return res.json(result);
    }
    res.json({
      success: false,
      mailtoUrl: result.mailtoUrl,
      error: result.error,
      message: result.message,
    });
  } catch (error) {
    console.error('Low-stock alert email error:', error);
    res.status(500).json({ error: error.message || 'Failed to send alert' });
  }
});

// In-app feedback messages (stored for admin; optional SMTP attempt)
app.post('/api/feedback', async (req, res) => {
  try {
    const message = req.body?.message;
    const userName = req.body?.userName || req.body?.user_name || '';
    const platform = req.body?.platform || '';
    const category = req.body?.category || 'feedback';
    const result = await db.createAppFeedback({
      userName,
      message,
      category,
      platform,
    });
    if (!result.success) {
      return res.status(400).json(result);
    }

    // Best-effort email if SMTP is configured (does not block in-app delivery)
    let email = null;
    try {
      const { sendFeedbackEmail, isSmtpConfigured } = require('./feedbackEmail');
      if (isSmtpConfigured()) {
        email = await sendFeedbackEmail({ message, userName, platform });
      }
    } catch (e) {
      console.warn('Optional feedback email skipped:', e?.message || e);
    }

    res.json({
      success: true,
      entry: result.entry,
      message: 'Message sent to admin.',
      emailSent: !!(email && email.success),
    });
  } catch (error) {
    console.error('Feedback create error:', error);
    res.status(500).json({ error: error.message || 'Failed to save feedback' });
  }
});

app.get('/api/feedback', async (req, res) => {
  try {
    const isAdmin =
      req.query.isAdmin === 'true' || req.query.is_admin === 'true';
    const userName = req.query.userName || req.query.user_name || '';
    const status = req.query.status || null;
    const limit = req.query.limit != null ? parseInt(req.query.limit, 10) : 200;
    if (!isAdmin && !String(userName).trim()) {
      return res.status(400).json({ error: 'userName required' });
    }
    const rows = await db.listAppFeedback({
      userName,
      status,
      limit,
      forAdmin: !!isAdmin,
    });
    const pendingCount = isAdmin ? await db.countPendingAppFeedback() : undefined;
    res.json({
      messages: rows,
      pendingCount,
    });
  } catch (error) {
    console.error('Feedback list error:', error);
    res.status(500).json({ error: 'Failed to list feedback' });
  }
});

app.patch('/api/feedback/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const status = req.body?.status;
    const closedBy = req.body?.closedBy || req.body?.closed_by || '';
    const result = await db.updateAppFeedbackStatus(id, { status, closedBy });
    if (!result.success) {
      const code = result.error === 'Not found' ? 404 : 400;
      return res.status(code).json(result);
    }
    res.json(result);
  } catch (error) {
    console.error('Feedback update error:', error);
    res.status(500).json({ error: 'Failed to update feedback' });
  }
});

app.get('/api/feedback/status', async (req, res) => {
  try {
    const pendingCount = await db.countPendingAppFeedback();
    res.json({
      pendingCount,
      inApp: true,
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to check feedback status' });
  }
});

// Start server
require('./stainFormulaRoutes').registerStainFormulaRoutes(app, db);
require('./overviewRoutes').registerOverviewRoutes(app, db);
require('./jobLookup').registerJobLookupRoutes(app, db);
require('./finishingRoutes').registerFinishing(app, db);
require('./userMessageRoutes').registerUserMessageRoutes(app, db);
require('./itemDocRoutes').registerItemDocRoutes(app, db);

app.listen(PORT, '0.0.0.0', () => {
  console.log(`CURE API server running on http://0.0.0.0:${PORT}`);
  console.log(`Access from other devices: http://YOUR_IP:${PORT}`);
});

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\nShutting down server...');
  db.close();
  process.exit(0);
});

