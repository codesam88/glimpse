<script>
  import { Menu, Portal } from '@skeletonlabs/skeleton-svelte'

  let {
    item = null,
    onEdit = null,
    onReply = null,
    onDelete = null,
    children,
  } = $props()

  let open = $state(false)

  function onSelect({ value }) {
    if (value === 'edit') onEdit?.()
    else if (value === 'reply') onReply?.()
    else if (value === 'delete') onDelete?.()
  }
</script>

<!-- One Menu per comment card. Skeleton's ContextTrigger does not forward
     Zag's `value`, so a single shared root would give every card trigger the
     same id; per-card roots keep ids/aria correct and let Zag own the anchor
     point, viewport-aware placement, focus and dismiss lifecycle. The card is
     rendered by the parent through the `children` snippet and keeps all its
     own handlers/markup. -->
<Menu
  {open}
  onOpenChange={({ open: next }) => { open = next }}
  onSelect={onSelect}
  aria-label="Comment actions"
  positioning={{
    placement: 'bottom-start',
    gutter: 0,
    flip: true,
    slide: true,
    overflowPadding: 8,
    fitViewport: true,
  }}
>
  <Menu.ContextTrigger>
    {#snippet element(attributes)}
      {@render children(attributes)}
    {/snippet}
  </Menu.ContextTrigger>

  {#if open}
    <Portal>
      <Menu.Positioner>
        <Menu.Content class="menu-popover context-menu z-[100]">
          {#if item && item.kind !== 'html'}
            <Menu.Item value="edit">
              {#snippet element(attributes)}
                <button {...attributes} class="menu-item w-full rounded-base px-2 py-1 text-left text-sm hover:preset-tonal data-[highlighted]:preset-tonal">Edit</button>
              {/snippet}
            </Menu.Item>
            <Menu.Item value="reply">
              {#snippet element(attributes)}
                <button {...attributes} class="menu-item w-full rounded-base px-2 py-1 text-left text-sm hover:preset-tonal data-[highlighted]:preset-tonal">↩ Reply</button>
              {/snippet}
            </Menu.Item>
            <Menu.Item value="delete">
              {#snippet element(attributes)}
                <button {...attributes} class="menu-item w-full rounded-base px-2 py-1 text-left text-sm hover:preset-tonal data-[highlighted]:preset-tonal">🗑 Delete</button>
              {/snippet}
            </Menu.Item>
          {:else}
            <span class="comment-meta">HTML comments are read-only</span>
          {/if}
        </Menu.Content>
      </Menu.Positioner>
    </Portal>
  {/if}
</Menu>
