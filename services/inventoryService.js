import config from '../config';
import IDGenerator from './idGenerator';
import { isNetworkError } from '../utils/transactionId';

const API_URL = config.API_URL;

// Helper function for API calls
async function _fetch(endpoint, options = {}) {
  const url = `${API_URL}${endpoint}`;
  const defaultOptions = {
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-cache',
      Pragma: 'no-cache',
    },
  };

  try {
    const response = await fetch(url, { ...defaultOptions, ...options });
    const rawText = await response.text();
    let data = null;
    if (rawText) {
      try {
        data = JSON.parse(rawText);
      } catch (e) {
        data = null;
      }
    }
    
    if (!response.ok) {
      const msg =
        (data && data.error) ||
        `HTTP ${response.status}${rawText ? `: ${rawText.slice(0, 200)}` : ''}`;
      throw new Error(msg);
    }
    
    return data ?? {};
  } catch (error) {
    console.error(`API error (${endpoint}):`, error);
    throw error;
  }
}

// Sherwin Williams color code format: H66(3 letters)(5 numbers)
// Example: H66AAA00001, H66AAA00002, H66AAB00001
class InventoryService {
  async getAllItems() {
    try {
      const items = await _fetch('/api/items');
      return Array.isArray(items) ? items : [];
    } catch (error) {
      console.error('Error getting items:', error);
      return [];
    }
  }

  async syncRecycleDatesFromAudit() {
    try {
      return await _fetch('/api/items/sync-recycle-dates', {
        method: 'POST',
        body: JSON.stringify({}),
      });
    } catch (error) {
      console.error('Error syncing recycle dates:', error);
      return { success: false, error: error.message };
    }
  }

  async zeroCustomQuantities(userName) {
    try {
      return await _fetch('/api/items/zero-custom-quantities', {
        method: 'POST',
        body: JSON.stringify({ userName: userName || 'admin' }),
      });
    } catch (error) {
      console.error('Error zeroing custom quantities:', error);
      return { success: false, error: error.message };
    }
  }

  async zeroStaleCustomQuantities(userName, staleDays = 2) {
    try {
      return await _fetch('/api/items/zero-stale-custom-quantities', {
        method: 'POST',
        body: JSON.stringify({
          userName: userName || 'admin',
          staleDays: staleDays != null ? Number(staleDays) : 2,
        }),
      });
    } catch (error) {
      console.error('Error zeroing stale custom quantities:', error);
      return { success: false, error: error.message };
    }
  }

  async syncJobHistoryFromOrders() {
    try {
      return await _fetch('/api/items/sync-job-history', {
        method: 'POST',
        body: JSON.stringify({}),
      });
    } catch (error) {
      console.error('Error syncing job history:', error);
      return { success: false, error: error.message };
    }
  }

  async getItem(itemId) {
    try {
      const encodedId = encodeURIComponent(itemId);
      const item = await _fetch(`/api/items/${encodedId}`);
      return item || null;
    } catch (error) {
      if (error.message.includes('404') || error.message.includes('not found')) {
        return null;
      }
      console.error('Error getting item:', error);
      return null;
    }
  }

  async getNextIdNumber() {
    try {
      const result = await _fetch('/api/settings/next-id');
      return result.nextId || 1;
    } catch (error) {
      console.error('Error getting next ID:', error);
      return 1;
    }
  }

  async getNextIdFormatted() {
    try {
      const result = await _fetch('/api/settings/next-id');
      if (result.nextIdFormatted && result.nextIdFormatted.trim()) {
        return result.nextIdFormatted.trim();
      }
      const counter = result.nextId ?? (await this.getNextIdNumber());
      return IDGenerator.counterToId(counter);
    } catch (error) {
      const counter = await this.getNextIdNumber();
      return IDGenerator.counterToId(counter);
    }
  }

  async setNextIdNumber(nextIdNumber, userName) {
    // Accept number or any non-empty string (no format restriction)
    const isNum = typeof nextIdNumber === 'number' || (typeof nextIdNumber === 'string' && /^\d+$/.test(String(nextIdNumber).trim()));
    const payload = isNum
      ? { nextId: typeof nextIdNumber === 'number' ? nextIdNumber : parseInt(String(nextIdNumber), 10), userName }
      : { nextId: String(nextIdNumber).trim(), userName };
    if (payload.nextId === '' || (isNum && (isNaN(payload.nextId) || payload.nextId < 1))) {
      return { success: false, error: 'Next ID must be a positive number or any non-empty string.' };
    }
    try {
      const result = await _fetch('/api/settings/next-id', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      return result;
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  async getMinQuantity() {
    try {
      const result = await _fetch('/api/settings/min-quantity');
      const n = result.minQuantity != null ? parseInt(result.minQuantity, 10) : 30;
      return isNaN(n) ? 30 : n;
    } catch (error) {
      return 30;
    }
  }

  /**
   * Suggested stock (2 weeks) from ~6 months check-outs.
   * Pass itemId for a single item; omit for all eligible items.
   */
  async getStockEstimates({ itemId = null } = {}) {
    try {
      const qs = itemId
        ? `?itemId=${encodeURIComponent(String(itemId).trim())}`
        : '';
      const result = await _fetch(`/api/items/stock-estimates${qs}`);
      return Array.isArray(result?.estimates) ? result.estimates : [];
    } catch (error) {
      console.error('Error fetching stock estimates:', error);
      return [];
    }
  }

  async getStockEstimateForItem(itemId) {
    if (!itemId) return null;
    const list = await this.getStockEstimates({ itemId });
    return list[0] || null;
  }

  /**
   * OCR a Finish Quantities Report screenshot (color + Cab LF).
   * Gallons = Cab LF / 6.
   */
  async ocrFinishQuantities(imageBase64OrDataUrl) {
    try {
      const result = await _fetch('/api/finish-quantities/ocr', {
        method: 'POST',
        body: JSON.stringify({ image: imageBase64OrDataUrl }),
      });
      return {
        success: true,
        rows: Array.isArray(result?.rows) ? result.rows : [],
        textPreview: result?.textPreview || '',
      };
    } catch (error) {
      console.error('Error OCR finish quantities:', error);
      return { success: false, error: error.message, rows: [] };
    }
  }

  async parseFinishQuantitiesText(text) {
    try {
      const result = await _fetch('/api/finish-quantities/parse', {
        method: 'POST',
        body: JSON.stringify({ text: String(text || '') }),
      });
      return {
        success: true,
        rows: Array.isArray(result?.rows) ? result.rows : [],
      };
    } catch (error) {
      console.error('Error parsing finish quantities:', error);
      return { success: false, error: error.message, rows: [] };
    }
  }

  async setMinQuantity(value, userName) {
    try {
      const num = typeof value === 'number' ? value : parseInt(String(value), 10);
      if (isNaN(num) || num < 0) {
        return { success: false, error: 'Minimum quantity must be 0 or greater.' };
      }
      await _fetch('/api/settings/min-quantity', {
        method: 'POST',
        body: JSON.stringify({ minQuantity: num, userName }),
      });
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  async getPaintExternalSuffix() {
    try {
      const result = await _fetch('/api/settings/paint-external-suffix');
      return (result && typeof result.suffix === 'string') ? result.suffix : '';
    } catch (error) {
      console.error('Error getting paint external suffix:', error);
      return '';
    }
  }

  async setPaintExternalSuffix(suffix, userName) {
    try {
      await _fetch('/api/settings/paint-external-suffix', {
        method: 'POST',
        body: JSON.stringify({ suffix, userName }),
      });
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  async getWastePrices() {
    try {
      const result = await _fetch('/api/settings/waste-prices');
      return result && typeof result === 'object' ? result : {};
    } catch (error) {
      console.error('Error getting waste prices:', error);
      return {};
    }
  }

  async setWastePrices(prices, userName) {
    try {
      await _fetch('/api/settings/waste-prices', {
        method: 'POST',
        body: JSON.stringify({ ...prices, userName }),
      });
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  async generateNextId() {
    try {
      const result = await _fetch('/api/settings/next-id');
      const custom = result.nextIdFormatted && String(result.nextIdFormatted).trim();
      if (custom) {
        // Use custom string once; clear it so next time we use counter (backend could clear, but we don't require that)
        return custom;
      }
      const current = result.nextId ?? (await this.getNextIdNumber());
      const formatted = IDGenerator.counterToId(current);
      await this.setNextIdNumber(current + 1, 'system');
      return formatted;
    } catch (error) {
      console.error('Error generating next ID:', error);
      return 'H66AAA00001';
    }
  }

  async migrateOldIds() {
    // Migration handled by server
    return { success: true, migrated: 0 };
  }

  async addItem(item) {
    try {
      let itemId = item.id;
      
      if (itemId != null && String(itemId).trim()) {
        itemId = String(itemId).trim();
        const existing = await this.getItem(itemId);
        if (existing) {
          return { success: false, error: `ID ${itemId} is already in use by another paint.` };
        }
      } else {
        itemId = await this.generateNextId();
      }
      
      const newItem = {
        id: itemId,
        name: item.name || 'Unnamed Item',
        quantity: item.quantity || 0,
        description: item.description || '',
        location: item.location || '',
        lastScanned: item.lastScanned || new Date().toISOString(),
        lastScannedBy: item.lastScannedBy || null,
        createdAt: item.createdAt || new Date().toISOString(),
        userName: item.userName || null,
        minQuantity: item.minQuantity != null ? item.minQuantity : undefined,
        price:
          item.price != null && item.price !== "" && !Number.isNaN(Number(item.price))
            ? Number(item.price)
            : 55.56,
        ...(item.type && { type: item.type }),
        ...(item.display_order != null && { display_order: item.display_order }),
        ...(item.hex_color && { hex_color: item.hex_color }),
        ...(item.lot_date && { lot_date: item.lot_date }),
        ...(item.recycle_date && { recycle_date: item.recycle_date }),
        ...(item.external_code && { external_code: item.external_code }),
        ...(item.rex != null &&
          String(item.rex).trim() !== "" && { rex: String(item.rex).trim() }),
        ...(item.is_mixing === true || item.is_mixing === false
          ? { is_mixing: item.is_mixing }
          : {}),
        ...(Object.prototype.hasOwnProperty.call(item, "unit_label") && {
          unit_label: item.unit_label,
        }),
        ...(Object.prototype.hasOwnProperty.call(item, "catalyst_percent") && {
          catalyst_percent: item.catalyst_percent,
        }),
        ...(Object.prototype.hasOwnProperty.call(item, "color_label") && {
          color_label: item.color_label,
        }),
      };

      const result = await _fetch('/api/items', {
        method: 'POST',
        body: JSON.stringify(newItem),
      });

      return result;
    } catch (error) {
      console.error('Error adding item:', error);
      return { success: false, error: error.message };
    }
  }

  async updateItem(itemId, updates, userName) {
    try {
      const encodedId = encodeURIComponent(itemId);
      const who =
        (userName && String(userName).trim()) ||
        (updates && updates.userName && String(updates.userName).trim()) ||
        "";
      const updateData = {
        ...updates,
        ...(who ? { userName: who } : {}),
      };
      
      const result = await _fetch(`/api/items/${encodedId}`, {
        method: 'PUT',
        body: JSON.stringify(updateData),
      });

      return result;
    } catch (error) {
      console.error('Error updating item:', error);
      return { success: false, error: error.message };
    }
  }

  // AP vs mixing is now handled via boolean is_mixing on add/update.

  async deleteItem(itemId, userName) {
    try {
      const encodedId = encodeURIComponent(itemId);
      const qs = userName ? `?userName=${encodeURIComponent(userName)}` : '';
      const result = await _fetch(`/api/items/${encodedId}${qs}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
      });
      return result && result.success ? result : { success: false, error: result?.error || 'Delete failed' };
    } catch (error) {
      console.error('Error deleting item:', error);
      return { success: false, error: error.message || 'Failed to delete item' };
    }
  }

  async updateQuantity(itemId, change, userName, actionType = null, extras = {}) {
    try {
      // Prefer caller-provided snapshot to skip an extra GET round-trip.
      let item =
        extras?.currentItem &&
        String(extras.currentItem.id) === String(itemId)
          ? extras.currentItem
          : null;
      if (!item && extras?.currentQuantity != null) {
        item = { id: itemId, quantity: extras.currentQuantity };
      }
      if (!item) {
        item = await this.getItem(itemId);
      }
      if (!item) {
        return { success: false, error: 'Item not found' };
      }

      const currentQty = Number(item.quantity) || 0;
      const newQuantity = currentQty + change;

      // For check-out / recycle, do not allow negative stock
      if (
        (actionType === 'check_out' || actionType === 'recycled') &&
        newQuantity < 0
      ) {
        const verb = actionType === 'recycled' ? 'recycle' : 'check out';
        return {
          success: false,
          error: `Only ${currentQty} gallon${currentQty !== 1 ? 's' : ''} available. You cannot ${verb} ${Math.abs(change)} gallons.`,
        };
      }

      const clampedQuantity = Math.max(0, newQuantity);
      const updateData = {
        quantity: clampedQuantity,
        lastScanned: new Date().toISOString(),
        lastScannedBy: userName || null,
        userName,
      };

      if (
        extras &&
        Object.prototype.hasOwnProperty.call(extras, 'location')
      ) {
        updateData.location = String(extras.location ?? '').trim();
      }

      // Custom colors: no stack when empty.
      const itemType = String(item.type || '').toLowerCase();
      if (
        (itemType === 'custom_paint' || itemType === 'custom_stain') &&
        clampedQuantity <= 0
      ) {
        updateData.location = '';
      }
      
      // Add action type flag for check_in/check_out
      if (actionType) {
        updateData._actionType = actionType;
        updateData._quantityChange = Math.abs(change); // Store the change amount
      }

      if (extras?.transactionId) {
        updateData._transactionId = String(extras.transactionId).trim();
      }
      if (extras?.orderId != null && String(extras.orderId).trim() !== "") {
        updateData._orderId = extras.orderId;
      }
      if (extras?.poNumber != null && String(extras.poNumber).trim() !== "") {
        updateData._poNumber = String(extras.poNumber).trim();
      }
      
      const result = await this.updateItem(itemId, updateData, userName);
      
      // If update succeeded but item is null, fetch it again
      if (result.success && !result.item) {
        const updatedItem = await this.getItem(itemId);
        if (updatedItem) {
          result.item = updatedItem;
        }
      }
      
      return result;
    } catch (error) {
      console.error('Error updating quantity:', error);
      const networkError = isNetworkError(error);
      return {
        success: false,
        error: error.message,
        networkError,
      };
    }
  }

  async updateItemId(oldId, newIdRaw, userName) {
    try {
      const oldIdStr = (oldId ?? '').toString();
      const newId = (newIdRaw ?? '').toString().trim();
      if (!newId) {
        return { success: false, error: 'New ID cannot be empty.' };
      }
      if (newId === oldIdStr) {
        return { success: true, itemId: newId };
      }

      const existing = await this.getItem(newId);
      if (existing) {
        return { success: false, error: `ID ${newId} is already in use.` };
      }

      const encodedOldId = encodeURIComponent(oldIdStr);
      const result = await _fetch(`/api/items/${encodedOldId}/change-id`, {
        method: 'POST',
        body: JSON.stringify({ newId, userName }),
      });

      return result;
    } catch (error) {
      console.error('Error updating item id:', error);
      return { success: false, error: error.message };
    }
  }

  async addJobToItem(itemId, jobName) {
    try {
      const id = itemId != null ? String(itemId).trim() : '';
      const job = jobName != null ? String(jobName).trim() : '';
      if (!id) return { success: false, error: 'Item ID is required.' };
      if (!job) return { success: false, error: 'Job number is required.' };
      return await _fetch(`/api/items/${encodeURIComponent(id)}/jobs`, {
        method: 'POST',
        body: JSON.stringify({ jobName: job }),
      });
    } catch (error) {
      console.error('Error adding job to item:', error);
      return { success: false, error: error.message };
    }
  }

  async testConnection() {
    try {
      const response = await fetch(`${API_URL}/api/health`);
      return response.ok;
    } catch (error) {
      return false;
    }
  }
}

export default new InventoryService();
