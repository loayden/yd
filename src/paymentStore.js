export const PAYMENT_METHODS = {
  cod: 'Cash on Delivery',
  vodafone: 'Vodafone Cash',
  instapay: 'InstaPay',
};

export const PAYMENT_STATUSES = [
  'Pending Payment',
  'Payment Submitted',
  'Under Review',
  'Paid',
  'Payment Rejected',
];

const CONFIG_KEY = 'yd-payment-config';
const ORDERS_KEY = 'yd-orders';

export const emptyPaymentConfig = {
  vodafoneCashNumber: '',
  instapayHandle: '',
  instapayAccountName: '',
};

export function readPaymentConfig() {
  try {
    return { ...emptyPaymentConfig, ...JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}') };
  } catch {
    return { ...emptyPaymentConfig };
  }
}

export function savePaymentConfig(config) {
  const next = {
    vodafoneCashNumber: String(config.vodafoneCashNumber || '').trim(),
    instapayHandle: String(config.instapayHandle || '').trim(),
    instapayAccountName: String(config.instapayAccountName || '').trim(),
  };
  localStorage.setItem(CONFIG_KEY, JSON.stringify(next));
  return next;
}

export function readOrders() {
  try {
    const orders = JSON.parse(localStorage.getItem(ORDERS_KEY) || '[]');
    return Array.isArray(orders) ? orders : [];
  } catch {
    return [];
  }
}

export function saveOrder(order) {
  const orders = readOrders();
  const existing = orders.findIndex((item) => item.orderNumber === order.orderNumber);
  if (existing >= 0) orders[existing] = order;
  else orders.unshift(order);
  localStorage.setItem(ORDERS_KEY, JSON.stringify(orders));
  return order;
}

export function updateOrderStatus(orderNumber, paymentStatus) {
  const orders = readOrders();
  const order = orders.find((item) => item.orderNumber === orderNumber);
  if (!order) return null;
  order.paymentStatus = paymentStatus;
  order.updatedAt = new Date().toISOString();
  saveOrder(order);
  return order;
}

export async function readEvidence(file) {
  if (!file) return null;
  const allowed = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
  const maxBytes = 5 * 1024 * 1024;
  if (!allowed.includes(file.type)) throw new Error('Upload a JPG, PNG, WebP, or PDF receipt.');
  if (file.size > maxBytes) throw new Error('Receipt must be smaller than 5 MB.');
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('The receipt could not be read.'));
    reader.readAsDataURL(file);
  });
  return { name: file.name, type: file.type, size: file.size, dataUrl };
}
