export const productName = 'VIVANT'

// Compatibility with existing product-issued presets and audit entries only.
// Do not rewrite persisted approvals, resource names, or free-form user text.
export const previousProductName = 'Vivant'

export function productLabel(text: string) {
  return text.replaceAll(previousProductName, productName)
}
