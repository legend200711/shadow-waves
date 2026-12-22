/** Gift management: prices, enable/disable, categories, and new gifts with uploaded art. */
import { h, raw, mount, safeUrl } from '../../core/dom.js';
import { icon } from '../../ui/icons.js';
import { admin, uploadGiftAsset } from '../../services/admin.js';
import { panel, table, badge, load, n, actionBtn, formSheet, typedConfirm, emptyBlock } from '../../ui/admin/kit.js';
import { giftArt } from '../../ui/gifts-ui.js';
import { toast } from '../../ui/toast.js';

const IMAGE_TYPES = 'image/png,image/webp,image/gif,image/jpeg';
const ANIM_TYPES = 'video/webm,video/mp4,image/gif,image/webp,image/png';

export function giftThumb(g) {
  const src = safeUrl(g.image || '');
  return src ? h('img.adm-gift-img', { src, alt: '', loading: 'lazy' }) : giftArt(g, 'adm-gift-art');
}

export async function render(el) {
  const box = h('div.adm-stack');
  el.append(box);
  const reload = () => load(box, () => admin('gifts/list'), d => paint(d));
  function paint(d) {
    const cats = d.categories || [];
    const catName = id => cats.find(c => c.id === id)?.name || id || '—';
    return [
      panel({ title: 'Gifts', sub: 'Prices and switches apply to every gift panel at once. Gifts never change battle scores: only taps do.', id: 'gifts',
        actions: [actionBtn('Add a gift', () => editGift(null, cats).then(r => r && reload()), { ic: 'plus', tone: 'primary', id: 'gift-add' })] },
      table({ rows: d.gifts, rowId: g => g.id, empty: 'No gifts.', columns: [
        { label: 'Gift', cell: g => h('span.adm-gift', giftThumb(g), h('span', h('b', g.name), h('small.muted', g.builtIn ? ` built-in · ${g.id}` : ` custom · ${g.id}`))) },
        { label: 'Price', cell: g => h('span', h('b', `${n(g.coins)} coins`), g.builtIn && g.defaultCoins !== g.coins ? h('small.muted', ` (default ${n(g.defaultCoins)})`) : null) },
        { label: 'Category', cell: g => catName(g.category) },
        { label: 'Status', cell: g => (g.enabled ? badge('On', 'green') : badge('Off', 'red')) },
        { label: 'Sent', cell: g => (g.sent == null ? '—' : n(g.sent)), cls: 'num' },
        { label: '', cell: g => h('div.adm-actions',
          actionBtn('Edit', () => editGift(g, cats).then(r => r && reload()), { ic: 'edit', id: `gift-edit-${g.id}` }),
          actionBtn(g.enabled ? 'Turn off' : 'Turn on', () => toggle(g).then(r => r && reload()), { id: `gift-toggle-${g.id}` }),
          g.builtIn ? null : actionBtn('Delete', () => removeGift(g).then(r => r && reload()), { tone: 'danger', id: `gift-delete-${g.id}` })) },
      ] })),
      panel({ title: 'Categories', sub: 'Group gifts in the gift panel. Up to 12.', id: 'gift-categories',
        actions: [actionBtn('Edit categories', () => editCategories(cats).then(r => r && reload()), { ic: 'edit', id: 'categories-edit' })] },
      cats.length ? h('div.adm-chips', ...cats.map(c => h('span.chip', c.name))) : emptyBlock('No categories yet. Gifts show in one list.', 'gift')),
    ];
  }
  reload();
}

function giftBody(g, v, image, animation) {
  return {
    ...(g ? { id: g.id } : {}), name: v.name, coins: v.coins, category: v.category || '', enabled: v.enabled,
    description: v.description || '', ...(g?.builtIn ? {} : { tier: Number(v.tier) || 1 }), image, animation,
    ...(typeof v.order === 'number' ? { order: v.order } : g ? { order: g.order } : {}),
  };
}
async function uploadIf(file, kind, current) {
  if (!file) return current || '';
  const r = await uploadGiftAsset(file, kind);
  return r.url;
}
function editGift(g, cats) {
  const builtIn = !!g?.builtIn;
  const preview = g ? h('div.adm-gift-preview', giftThumb(g), g.animation ? h('small.muted', 'Has an animation') : null) : null;
  return formSheet({
    title: g ? `Edit ${g.name}` : 'Add a gift', submit: g ? 'Save gift' : 'Add gift', tone: 'primary',
    intro: h('div', preview,
      h('p.muted.small', builtIn ? 'A built-in gift keeps its art unless you upload an image. Its id never changes, so its history stays together.' : 'Upload the gift\'s image (PNG, WebP, GIF or JPEG, up to 2 MB). An animation is optional (WebM, MP4, GIF, WebP or PNG, up to 8 MB).')),
    fields: [
      { name: 'name', label: 'Name', value: g?.name || '', required: true, max: 40 },
      { name: 'coins', label: 'Price in coins', type: 'number', value: g?.coins ?? 10, required: true, min: 1, max: 100000, step: 1 },
      { name: 'category', label: 'Category', type: 'select', options: [['', 'No category'], ...cats.map(c => [c.id, c.name])], value: g?.category || '' },
      builtIn ? null : { name: 'tier', label: 'Effect size', type: 'select', options: [['1', 'Small'], ['2', 'Big'], ['3', 'Full screen']], value: String(g?.tier || 1) },
      { name: 'image', label: g?.image ? 'Replace image' : builtIn ? 'Image (optional, replaces the built-in art)' : 'Image', type: 'file', accept: IMAGE_TYPES, required: !g },
      { name: 'animation', label: g?.animation ? 'Replace animation' : 'Animation (optional)', type: 'file', accept: ANIM_TYPES },
      { name: 'description', label: 'Description (optional)', value: g?.description || '', max: 120 },
      { name: 'order', label: 'Position in the panel (lower shows first)', type: 'number', value: g?.order ?? 100, step: 1 },
      { name: 'enabled', label: 'On (shown in the gift panel)', type: 'checkbox', value: g ? g.enabled : true },
    ].filter(Boolean),
    onSubmit: async v => {
      if (!(Number.isInteger(v.coins) && v.coins >= 1)) throw Object.assign(new Error('bad'), { userMessage: 'The price must be a whole number of coins.' });
      const image = await uploadIf(v.image, 'image', g?.image);
      const animation = await uploadIf(v.animation, 'animation', g?.animation);
      const r = await admin('gifts/save', giftBody(g, v, image, animation));
      toast(g ? 'Gift saved.' : 'Gift added.', { type: 'success' });
      return r;
    },
  });
}
function toggle(g) {
  return admin('gifts/save', { ...giftBody(g, { name: g.name, coins: g.coins, category: g.category, enabled: !g.enabled, description: g.description, tier: g.tier, order: g.order }, g.image, g.animation) })
    .then(r => { toast(g.enabled ? `${g.name} is off.` : `${g.name} is on.`, { type: 'success' }); return r; });
}
function removeGift(g) {
  return typedConfirm({
    title: `Delete ${g.name}`, expect: g.id.toUpperCase(), submit: 'Delete gift',
    message: 'The gift leaves the gift panel. Gifts already sent keep their history.',
    onSubmit: v => admin('gifts/delete', { id: g.id, confirm: v.confirm }),
  });
}
function editCategories(cats) {
  return formSheet({
    title: 'Gift categories', submit: 'Save categories', tone: 'primary',
    intro: 'One category per line, in the order the gift panel shows them.',
    fields: [{ name: 'list', label: 'Categories', type: 'textarea', rows: 6, value: cats.map(c => c.name).join('\n'), max: 400 }],
    onSubmit: v => admin('gifts/categories', { categories: v.list.split('\n').map(s => s.trim()).filter(Boolean).map(name => ({ id: (cats.find(c => c.name === name)?.id) || name, name })) }),
  });
}
