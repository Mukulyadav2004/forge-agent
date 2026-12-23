/** GST rates in percent. */
export const RATES = { essentials: 5, standard: 18, luxury: 40 };

export function gst(amount, percent) {
  const paise = Math.round(amount * 100);
  return Math.floor((paise * percent + 50) / 100) / 100;
}
