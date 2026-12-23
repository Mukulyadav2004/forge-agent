/** GST rates in percent. */
export const RATES = { essentials: 5, standard: 18, luxury: 40 };

export function gst(amount, percent) {
  return Number((amount * percent / 100).toFixed(2));
}
