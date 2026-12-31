const sections = [{ id: 1, name: 'BEBÉ', icon: 'Baby', color: '#12b5c5' }]
export const userRepository = { getUsers: async () => [] }
export const db = {
  getAll: async table => table === 'main_sections' ? [...sections] : [],
  getStoreInfo: async () => null,
  uploadFile: async (_, path, file) => URL.createObjectURL(file),
  insert: async (_, row) => sections.push({ ...row, id: crypto.randomUUID() }),
  update: async (_, id, row) => Object.assign(sections.find(s => s.id === id), row),
  delete: async (_, id) => { const i = sections.findIndex(s => s.id === id); if (i >= 0) sections.splice(i, 1) }
}
export const supabase = { auth: { mfa: { listFactors: async () => ({ data: { all: [] } }) } } }
export const useAuth = () => ({ role: 'admin', mfaLevel: 'aal2' })
export const useToast = () => ({ showToast: message => window.alert(message) })
