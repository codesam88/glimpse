<script>
  import { Menu } from '@skeletonlabs/skeleton-svelte'
  import Icon from './Icon.svelte'
  let {
    label = '',
    icon = '',
    items = [],
    open = $bindable(false),
    onOpenChange = null,
    testId = '',
  } = $props()

  // Zag identifies items by value (not index), so ids stay stable while the
  // item list is rebuilt on every parent state change.
  function itemValue(item, i) {
    return item.id || `item-${i}`
  }

  function formatShortcut(s) {
    if (!s) return ''
    return Array.isArray(s) ? s.join(' / ') : String(s)
  }

  function onSelect(details) {
    const item = items.find((it, i) => !it.separator && itemValue(it, i) === details.value)
    item?.run?.()
  }

  // Controlled open: the parent owns which menubar menu is open. Zag still
  // reports every open/close request (trigger click, Escape, outside click,
  // item select) so the parent can keep a single menu open. When a parent
  // callback is supplied, the parent owns the value; assigning locally here
  // would desync the unmounted content from the parent's state.
  function handleOpenChange(details) {
    if (onOpenChange) onOpenChange(details.open)
    else open = details.open
  }
</script>

<Menu
  {open}
  onOpenChange={handleOpenChange}
  onSelect={onSelect}
  positioning={{
    placement: 'bottom-start',
    gutter: 4,
    flip: true,
    slide: true,
    overflowPadding: 8,
    fitViewport: true,
  }}
>
  <Menu.Trigger
    class="menu-trigger btn btn-sm preset-tonal gap-1 text-surface-950-50"
    data-testid={testId}
  >
    {#if icon}<Icon name={icon} size={16} />{/if}
    <span class="menu-trigger-label">{label}</span>
    <Icon name="menu-down" size={14} />
  </Menu.Trigger>

  {#if open}
  <Menu.Positioner>
    <Menu.Content
      class="menu-popover z-[100] flex max-h-[var(--available-height)] min-w-[200px] max-w-[calc(100vw-16px)] flex-col gap-0.5 overflow-y-auto rounded-container p-1 preset-filled-surface-100-900 shadow-lg"
    >
      {#each items as item, i (i)}
        {#if item.separator}
          <Menu.Separator class="menu-sep my-1 border-t border-surface-200-800" />
        {:else if item.heading}
          <div class="menu-heading px-2 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide opacity-60" role="presentation">{item.label}</div>
        {:else}
          <Menu.Item
            value={itemValue(item, i)}
            disabled={!!item.disabled}
            data-checked={!!item.checked}
            data-testid={item.testId || (item.id ? 'action-' + item.id : undefined)}
            class="menu-item gap-2 rounded-base px-2 py-1 text-left text-sm hover:preset-tonal data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[highlighted]:preset-tonal"
          >
            {#if item.icon}
              <span class="menu-item-icon inline-flex items-center"><Icon name={item.icon} size={16} /></span>
            {/if}
            <span class="menu-item-label flex-1">{item.label}</span>
            <span class="menu-item-check" aria-hidden="true">{item.checked ? '✓' : ''}</span>
            {#if item.shortcut && item.shortcut.length}
              <span class="menu-item-shortcut ml-3 whitespace-nowrap text-xs opacity-70">{formatShortcut(item.shortcut)}</span>
            {/if}
          </Menu.Item>
        {/if}
      {/each}
    </Menu.Content>
  </Menu.Positioner>
  {/if}
</Menu>
