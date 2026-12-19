<script>
  import { onMount } from 'svelte';
  import dayjs from 'dayjs';
  import { base } from '$app/paths';
  import { goto } from '$app/navigation';
  import { logout } from '$lib/stores/auth.js';
  import { hideCompletedStore, weekDataStore } from '$lib/stores/timer.js';
  import { celebrationStore, setCelebrationSound } from '$lib/stores/celebration.js';
  import HabitRow from './HabitRow.svelte';
  import { isNarrow } from '$lib/stores/viewport.js';

  export let groupsStore;
  export let onEdit = null;
  export let onArchive = null;
  export let onUnarchive = null;
  export let onPermanentDelete = null;
  export let onOpenNote = null;
  export let scroll = false;
  export let externalHeader = false;
  export let showArchived = false;
  export let hideCompleted = false;

  let groups = [];
  let archivedHabits = [];
  let completedIds = {};
  let completedLoaded = false;
  let mounted = false;

  // Drag state
  let draggedType = null; // 'group' | 'habit'
  let draggedGroup = null;
  let draggedHabit = null;
  let dropTarget = null;
  let dropTargetType = null;
  let dropColumnTarget = null;
  let dropAfter = false;
  let dropProcessed = false;

  // Desktop board geometry: up to five equal lanes, fewer when the panel is
  // too narrow to give each one a readable card. Derived from the panel
  // itself (not the window) so the side rail appearing doesn't miscount.
  const MIN_COLUMN_PX = 225;
  const COLUMN_GAP_PX = 10;
  const MAX_COLUMNS = 5;
  const GROUP_ACCENTS = ['#8fb9a8', '#e6b17e', '#c9a6e6', '#d2b46a', '#8eb7d9'];
  let columnCount = 1;
  let columnBuckets = [];

  function trackColumns(node) {
    const measure = () => {
      const width = node.clientWidth;
      const cols = width
        ? Math.max(
            1,
            Math.min(
              MAX_COLUMNS,
              Math.floor((width + COLUMN_GAP_PX) / (MIN_COLUMN_PX + COLUMN_GAP_PX)),
            ),
          )
        : 1;
      if (cols !== columnCount) columnCount = cols;
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return { destroy: () => ro.disconnect() };
  }

  function storedColumn(group) {
    const raw = Number(group?.column_index);
    if (!Number.isFinite(raw) || raw < 0) return 0;
    return Math.min(MAX_COLUMNS - 1, Math.floor(raw));
  }

  function groupAccent(group, index) {
    if (group.color) return group.color;
    const id = Number(group.id) || index + 1;
    return GROUP_ACCENTS[(Math.max(1, id) - 1) % GROUP_ACCENTS.length];
  }

  function displayColumn(group) {
    return Math.min(storedColumn(group), Math.max(0, columnCount - 1));
  }

  function buildColumns(list, count) {
    const buckets = Array.from({ length: count }, () => []);
    for (const group of list) {
      buckets[displayColumn(group)].push(group);
    }
    for (const bucket of buckets) {
      bucket.sort(
        (a, b) => (Number(a.order_index) || 0) - (Number(b.order_index) || 0) || a.id - b.id,
      );
    }
    return buckets;
  }

  // Group editing
  let editingGroupId = null;
  let editingGroupName = '';
  let showGroupMenuId = null;
  let showIconColorId = null;

  // New group
  let showNewGroupInput = false;
  let newGroupName = '';

  const ICONS = [
    '',
    // favorites
    '🔥', '⭐', '⚡', '❤️', '🎯', '✨', '💎', '🏆',
    // work & study
    '💼', '💻', '📚', '📖', '🖊️', '✏️', '📝', '🗒️', '📐', '🔬', '🏫', '🧑‍💻',
    '📊', '📈', '🗂️', '📌', '📎', '🖥️', '⌨️', '🖱️', '📱', '☎️', '✉️', '🗓️',
    '💰', '💳', '🏦', '📦', '💡', '🎓',
    // health & fitness
    '💪', '🫀', '🩺', '💊', '🦷', '👟', '🏃', '🚴', '🏊', '🧘', '🤸', '🧗',
    '🥊', '⚽', '🏀', '🎾', '🏓', '🥗', '🍎', '🥦', '💧', '🍵', '☕', '🚭', '🛌',
    // daily & home
    '🏠', '💤', '🧴', '🚿', '🪥', '🧹', '🧺', '🛏️', '🍳', '🛒', '🗑️', '🧽',
    '🌱', '🪴', '🐕', '🐈', '🔑', '🚗', '⏰', '📅', '✅',
    // creative & hobbies
    '🎵', '🎨', '🖌️', '📷', '🎬', '🎮', '🕹️', '🎸', '🎹', '🎤', '🎧', '🎻',
    '🎲', '♟️', '🧩', '✂️', '🧶', '🪡', '📸', '🎭',
    // nature & outdoors
    '🌳', '🌲', '🌸', '🌻', '🍀', '🌵', '🍁', '🌤️', '🌧️', '❄️', '🌊', '🏔️',
    '🌙', '☀️', '🌈', '🐝', '🦋', '🐟', '🪶',
    // people & mood
    '🧠', '👥', '🤝', '💬', '💌', '🎉', '🎁', '🙏', '😊', '😌', '🫂',
    '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🌟', '🥇', '🎖️',
    // travel & misc
    '✈️', '🚂', '🚲', '⛺', '🗺️', '🧳', '🏖️', '🏕️', '⛰️', '🌍', '🧭',
    '⏳', '⏱️', '🔔', '🔒', '🔓',
  ];
  const COLORS = ['', '#f38ba8', '#fab387', '#f9e2af', '#a6e3a1', '#94e2d5', '#89dceb', '#74c7ec', '#b4befe', '#cba6f7', '#eba0ac'];

  onMount(() => {
    mounted = true;
    const unsub = groupsStore.subscribe(v => { groups = v; });
    const unsubHide = hideCompletedStore.subscribe(v => hideCompleted = v);

    const handleSync = () => refresh();
    const handleSessionSync = () => checkCompleted();
    window.addEventListener('sync:habits', handleSync);
    window.addEventListener('sync:sessions', handleSessionSync);
    return () => {
      unsub();
      unsubHide();
      window.removeEventListener('sync:habits', handleSync);
      window.removeEventListener('sync:sessions', handleSessionSync);
    };
  });

  async function refresh() {
    if (showArchived) {
      const res = await fetch(`${base}/api/habits?archived=true`);
      archivedHabits = await res.json();
    } else {
      const res = await fetch(`${base}/api/habits`);
      const data = await res.json();
      groupsStore.set(data);
    }
  }

  function toggleShowArchived() {
    showArchived = !showArchived;
    if (showArchived) {
      hideCompleted = false;
      hideCompletedStore.set(false);
    }
    refresh();
  }

  function isHabitCompleted(habit, row) {
    if (!row) return false;
    if (habit.habit_type === 'boolean') return true;
    if (habit.habit_type === 'timer') return row.duration_seconds > 0;
    if (habit.habit_type === 'number') return (row.value ?? 0) >= (habit.min_value || 0);
    return false;
  }

  async function checkCompleted() {
    const today = dayjs().format('YYYY-MM-DD');
    const { startDate, endDate } = getWeekRange();
    const res = await fetch(`${base}/api/sessions?type=weekdata&startDate=${startDate}&endDate=${endDate}`);
    const data = await res.json();
    const allRows = data.rows || [];
    const flatHabits = groups.flatMap(g => g.habits);
    const results = {};
    for (const h of flatHabits) {
      const row = allRows.find(r => r.habit_id === h.id && r.date === today);
      results[h.id] = isHabitCompleted(h, row);
    }
    completedIds = results;
    completedLoaded = true;
    weekDataStore.set(allRows);
  }

  function getWeekRange() {
    const today = dayjs();
    const dayOfWeek = today.day();
    const monday = today.subtract((dayOfWeek + 6) % 7, 'day');
    const sunday = monday.add(6, 'day');
    return { startDate: monday.format('YYYY-MM-DD'), endDate: sunday.format('YYYY-MM-DD') };
  }

  async function toggleHideCompleted() {
    await checkCompleted();
    hideCompleted = !hideCompleted;
    hideCompletedStore.set(hideCompleted);
  }

  // --- Group actions ---

  async function toggleGroupCollapsed(group) {
    const newCollapsed = !group.collapsed;
    await fetch(`${base}/api/groups/${group.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ collapsed: newCollapsed ? 1 : 0 }),
    });
    await refresh();
  }

  async function createGroup() {
    if (!newGroupName.trim()) return;
    await fetch(`${base}/api/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newGroupName.trim() }),
    });
    newGroupName = '';
    showNewGroupInput = false;
    await refresh();
  }

  function startEditGroup(group) {
    editingGroupId = group.id;
    editingGroupName = group.name;
    showGroupMenuId = null;
  }

  async function saveGroupName(group) {
    if (!editingGroupName.trim()) {
      editingGroupId = null;
      return;
    }
    await fetch(`${base}/api/groups/${group.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: editingGroupName.trim() }),
    });
    editingGroupId = null;
    await refresh();
  }

  async function deleteGroup(group) {
    if (!confirm(`Delete group "${group.name}"? Habits will move to General.`)) return;
    showGroupMenuId = null;
    await fetch(`${base}/api/groups/${group.id}`, { method: 'DELETE' });
    await refresh();
  }

  async function updateGroupIconColor(group, icon, color) {
    await fetch(`${base}/api/groups/${group.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ icon, color }),
    });
    await refresh();
  }

  // --- Drag & Drop ---

  function handleDragStart(type, item, event) {
    draggedType = type;
    if (type === 'group') draggedGroup = item;
    else draggedHabit = item;
    dropTarget = null;
    dropTargetType = null;
    dropColumnTarget = null;
    dropProcessed = false;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', String(item.id));
    event.dataTransfer.setData(`application/x-${type}`, String(item.id));
  }

  function handleDragOver(type, item, event) {
    if (!draggedType) return;
    if (draggedType === 'group' && type !== 'group') return;
    if (draggedType === 'habit' && type === 'habit' && draggedHabit?.id === item.id) return;
    if (draggedType === 'group' && type === 'group' && draggedGroup?.id === item.id) return;

    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    dropTarget = item;
    dropTargetType = type;
    dropColumnTarget = null;

    if (type === 'group') {
      if (draggedType === 'group') {
        const rect = event.currentTarget.getBoundingClientRect();
        dropAfter = event.clientY > rect.top + rect.height / 2;
      } else {
        dropAfter = false;
      }
    } else {
      const clientY = event.clientY;
      const rect = event.currentTarget.getBoundingClientRect();
      dropAfter = clientY > rect.top + rect.height / 2;
    }
  }

  async function handleDragEnd() {
    if (!dropProcessed && dropTargetType === 'column' && dropColumnTarget !== null) {
      dropProcessed = true;
      await dropGroupInColumn(dropColumnTarget);
    } else if (!dropProcessed && dropTarget) {
      dropProcessed = true;
      await doDrop();
    }
    draggedType = null;
    draggedGroup = null;
    draggedHabit = null;
    dropTarget = null;
    dropTargetType = null;
    dropColumnTarget = null;
    dropProcessed = false;
  }

  async function handleDrop(type, item, event) {
    event.preventDefault();
    event.stopPropagation();
    if (!draggedType) return;
    dropProcessed = true;
    await doDrop();
  }

  // The lane itself is a drop target (for an empty column, or the empty space
  // under the last card). A card's header owns drops over the card.
  function handleColumnDragOver(colIndex, event) {
    if (draggedType !== 'group') return;
    if (event.target?.closest?.('.group-section')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    dropTarget = null;
    dropTargetType = 'column';
    dropColumnTarget = colIndex;
    dropAfter = true;
  }

  async function handleColumnDrop(colIndex, event) {
    if (draggedType !== 'group') return;
    if (event.target?.closest?.('.group-section')) return;
    event.preventDefault();
    event.stopPropagation();
    if (dropProcessed) return;
    dropProcessed = true;
    await dropGroupInColumn(colIndex);
  }

  async function dropGroupInColumn(colIndex) {
    const dg = draggedGroup;
    if (!dg || draggedType !== 'group') return;
    const maxOrder = groups.reduce(
      (max, g) => Math.max(max, Number(g.order_index) || 0),
      -1,
    );
    const column = Math.max(0, Math.min(MAX_COLUMNS - 1, colIndex));
    await fetch(`${base}/api/groups/${dg.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ column_index: column, order_index: maxOrder + 1 }),
    });
    await refresh();
  }

  async function doDrop() {
    const dt = draggedType;
    const dg = draggedGroup;
    const dh = draggedHabit;
    const target = dropTarget;
    const targetType = dropTargetType;
    const after = dropAfter;

    if (dt === 'group' && target && dg) {
      const targetGroup = target;
      if (dg.id === targetGroup.id) return;
      const targetColumn = storedColumn(targetGroup);
      const siblings = groups
        .filter(g => storedColumn(g) === targetColumn && g.id !== dg.id)
        .sort((a, b) => (Number(a.order_index) || 0) - (Number(b.order_index) || 0) || a.id - b.id);
      const targetIndex = siblings.findIndex(g => g.id === targetGroup.id);
      let newOrder;
      if (after && targetIndex !== -1) {
        const nextGroup = siblings[targetIndex + 1];
        newOrder = nextGroup ? nextGroup.order_index : (targetGroup.order_index + 1);
      } else {
        newOrder = targetGroup.order_index;
      }
      await fetch(`${base}/api/groups/${dg.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_index: newOrder, column_index: targetColumn }),
      });
    } else if (dt === 'habit' && target && dh) {
      if (targetType === 'group') {
        const targetGroup = target;
        const maxOrder = targetGroup.habits.length > 0
          ? Math.max(...targetGroup.habits.map(h => h.order_index))
          : -1;
        const newOrder = maxOrder + 1;
        await fetch(`${base}/api/habits/${dh.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ group_id: targetGroup.id, order_index: newOrder }),
        });
      } else {
        const targetHabit = target;
        const targetGroupId = targetHabit.group_id;
        const targetGroup = groups.find(g => g.id === targetGroupId);
        const habitsInGroup = targetGroup?.habits ?? [];
        const targetIndex = habitsInGroup.findIndex(h => h.id === targetHabit.id);
        if (targetIndex === -1) return;

        let newOrder;
        if (after) {
          const nextHabit = habitsInGroup[targetIndex + 1];
          newOrder = nextHabit ? nextHabit.order_index : (targetHabit.order_index + 1);
        } else {
          newOrder = targetHabit.order_index;
        }
        await fetch(`${base}/api/habits/${dh.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ group_id: targetGroupId, order_index: newOrder }),
        });
      }
    }
    await refresh();
  }

  async function signOut() {
    await logout();
    goto(`${base}/login`);
  }

  export function openNewGroup() {
    if (showArchived) return;
    showNewGroupInput = true;
  }

  export function toggleArchived() {
    toggleShowArchived();
  }

  export function toggleHide() {
    toggleHideCompleted();
  }

  $: visibleGroups = groups.map(g => {
    const visibleHabits = (hideCompleted && completedLoaded)
      ? g.habits.filter(h => !completedIds[h.id])
      : g.habits;
    return { ...g, visibleHabits, visibleCount: visibleHabits.length };
  }).filter(g => !hideCompleted || g.visibleCount > 0 || !completedLoaded);
  $: columnBuckets = buildColumns(visibleGroups, columnCount);
</script>

<div class="habit-list" class:page-scroll={scroll} class:external-header={externalHeader}>
  {#if mounted}
    <div class="habit-list-header">
      {#if !showArchived}
        <div class="header-left">
          <button class="add-group-btn" on:click={() => showNewGroupInput = true} aria-label="New group"><span class="chip-glyph">+</span><span class="chip-label">Group</span></button>
          <button class="note-btn" on:click={() => onOpenNote?.()} aria-label="Add a note"><span class="chip-glyph">📝</span><span class="chip-label">Note</span></button>
        </div>
        <div class="header-toggles">
          <button class="archive-toggle sound-toggle" class:muted={!$celebrationStore.sound} on:click={() => setCelebrationSound(!$celebrationStore.sound)}
            aria-label={$celebrationStore.sound ? 'Mute check-off sounds' : 'Unmute check-off sounds'}>
            <span class="chip-glyph">{$celebrationStore.sound ? '🔔' : '🔕'}</span><span class="chip-label">{$celebrationStore.sound ? 'Sound on' : 'Sound off'}</span>
          </button>
          <button class="hide-toggle" class:active={hideCompleted} on:click={toggleHideCompleted}
            aria-label={hideCompleted ? 'Show all' : 'Hide done'}>
            <span class="chip-glyph">{hideCompleted ? '👁️' : '🙈'}</span><span class="chip-label">{hideCompleted ? 'Show all' : 'Hide done'}</span>
          </button>
          <button class="archive-toggle" on:click={toggleShowArchived} aria-label="Show archived">
            <span class="chip-glyph">📁</span><span class="chip-label">Show archived</span>
          </button>
          <button class="archive-toggle signout-btn" on:click={signOut} aria-label="Sign out">
            <span class="chip-glyph">⏻</span><span class="chip-label">Sign out</span>
          </button>
        </div>
      {:else}
        <button class="archive-toggle back" on:click={toggleShowArchived}>
          🔙 Back to active
        </button>
      {/if}
    </div>
    {#if !showArchived && showNewGroupInput}
      <div class="new-group-row">
        <input type="text" bind:value={newGroupName} placeholder="Group name..." on:keydown={(e) => e.key === 'Enter' && createGroup()} />
        <button on:click={createGroup}>Add</button>
        <button on:click={() => { showNewGroupInput = false; newGroupName = ''; }}>Cancel</button>
      </div>
    {/if}
  {/if}
  <div class="habit-list-inner" class:archive-mode={showArchived}>
    {#if !showArchived}
      <div class="habit-columns" class:dragging-group={draggedType === 'group'} style="--habit-cols: {columnCount}" use:trackColumns>
        {#each columnBuckets as column, colIndex (colIndex)}
          <div class="habit-column"
            class:drop-target={draggedType === 'group' && dropTargetType === 'column' && dropColumnTarget === colIndex}
            on:dragover={(e) => handleColumnDragOver(colIndex, e)}
            on:drop={(e) => handleColumnDrop(colIndex, e)}>
            {#each column as group (group.id)}
              <div class="group-section"
                class:is-empty={group.visibleCount === 0}
                class:dragging={draggedType === 'group' && draggedGroup && draggedGroup.id === group.id}
                class:drop-before={draggedType === 'group' && dropTargetType === 'group' && dropTarget && dropTarget.id === group.id && !dropAfter}
                class:drop-after={draggedType === 'group' && dropTargetType === 'group' && dropTarget && dropTarget.id === group.id && dropAfter}
                class:drop-target={draggedType === 'group' && dropTargetType === 'group' && dropTarget && dropTarget.id === group.id}
                style="--gc: {groupAccent(group, groups.indexOf(group))}">
          <div class="group-header"
            draggable={true}
            on:dragstart={(e) => handleDragStart('group', group, e)}
            on:dragend={handleDragEnd}
            on:dragover|capture={(e) => handleDragOver('group', group, e)}
            on:drop|capture={(e) => handleDrop('group', group, e)}>
            <div class="group-drag-handle">⋮⋮</div>
            <span class="group-icon">{group.icon || group.name.slice(0, 1).toUpperCase()}</span>
            {#if editingGroupId === group.id}
              <input class="group-name-input" type="text" bind:value={editingGroupName} on:blur={() => saveGroupName(group)} on:keydown={(e) => e.key === 'Enter' && saveGroupName(group)} />
            {:else}
              <span class="group-name" on:click={() => toggleGroupCollapsed(group)}>{group.name}</span>
            {/if}
            <span class="group-count">{group.visibleCount}</span>
            <button class="group-chevron" on:click={() => toggleGroupCollapsed(group)}>
              {group.collapsed ? '▶' : '▼'}
            </button>
            <button class="group-menu-btn" on:click|stopPropagation={() => showGroupMenuId = showGroupMenuId === group.id ? null : group.id}>⋯</button>
          </div>

          {#if showGroupMenuId === group.id}
            <div class="group-menu">
              <button on:click={() => startEditGroup(group)}>Rename</button>
              <button on:click={() => { showIconColorId = showIconColorId === group.id ? null : group.id; showGroupMenuId = null; }}>Icon & Color</button>
              <button on:click={() => deleteGroup(group)}>Delete</button>
            </div>
          {/if}

          {#if showIconColorId === group.id}
            <div class="icon-color-picker">
              <div class="picker-row picker-icons">
                {#each ICONS as icon}
                  <button class="picker-icon" class:active={group.icon === icon} on:click={() => updateGroupIconColor(group, icon, group.color)}>{icon || '○'}</button>
                {/each}
              </div>
              <div class="picker-row">
                {#each COLORS as color}
                  <button class="picker-color" class:active={group.color === color} style="background: {color || '#363a4f'}; border-color: {color || '#454a60'}" on:click={() => updateGroupIconColor(group, group.icon, color)}></button>
                {/each}
              </div>
            </div>
          {/if}

          {#if !group.collapsed}
            {#each group.visibleHabits as habit (habit.id)}
              {#if draggedType === 'habit' && dropTarget && dropTarget.id === habit.id && !dropAfter}
                <div class="drop-ghost">{draggedHabit.description}</div>
              {/if}
              <div class="habit-wrapper"
                class:dragging={draggedType === 'habit' && draggedHabit && draggedHabit.id === habit.id}
                class:drop-target={draggedType === 'habit' && dropTarget && dropTarget.id === habit.id}
                draggable={true}
                on:dragstart={(e) => handleDragStart('habit', habit, e)}
                on:dragend={handleDragEnd}
                on:dragover|capture={(e) => handleDragOver('habit', habit, e)}
                on:drop|capture={(e) => handleDrop('habit', habit, e)}
                aria-label={`Drag to reorder - ${habit.description}`}>
                <HabitRow {habit} {onEdit} {onArchive} />
                {#if draggedType === 'habit' && draggedHabit && draggedHabit.id === habit.id}
                  <div class="drag-ghost"></div>
                {/if}
                {#if draggedType === 'habit' && dropTarget && dropTarget.id === habit.id && dropAfter}
                  <div class="drop-ghost">{draggedHabit.description}</div>
                {/if}
              </div>
            {/each}
          {/if}
        </div>
            {/each}
            {#if draggedType === 'group' && dropTargetType === 'column' && dropColumnTarget === colIndex && draggedGroup}
              <div class="drop-ghost">{draggedGroup.name}</div>
            {/if}
          </div>
        {/each}
      </div>
    {:else}
      {#if archivedHabits.length === 0}
        <div class="empty-archive">No archived habits</div>
      {:else}
        {#each archivedHabits as habit (habit.id)}
          <div class="archived-row">
            <div class="archived-info">
              <span class="archived-desc">{habit.description}</span>
              {#if habit.group_name}<span class="archived-group">{habit.group_name}</span>{/if}
            </div>
            <div class="archived-actions">
              <button class="unarchive-btn" on:click={() => onUnarchive?.(habit)}>Restore</button>
              <button class="perm-delete-btn" on:click={() => onPermanentDelete?.(habit)}>Delete</button>
            </div>
          </div>
        {/each}
      {/if}
    {/if}

    {#if $isNarrow}
      <div class="list-footer">
        <slot name="footer" />
      </div>
    {/if}
  </div>
</div>

<style>
  .habit-list {
    flex: 1;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    min-height: 0;
    padding: 0;
  }

  /* One row of icon chips on a phone: the same six actions, a third of the height. */
  .habit-list-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 0 0 6px;
    gap: 6px;
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .habit-list-header::-webkit-scrollbar {
    display: none;
  }

  .chip-glyph {
    line-height: 1;
  }

  /* The glyph carries the chip on a phone; the word is for the desktop rail. */
  .chip-label {
    display: none;
  }

  .header-left {
    display: flex;
    gap: 6px;
    align-items: center;
    flex-shrink: 0;
  }

  .header-toggles {
    display: flex;
    gap: 6px;
    align-items: center;
    flex-shrink: 0;
    margin-left: auto;
  }

  .add-group-btn,
  .note-btn,
  .hide-toggle,
  .archive-toggle {
    background: none;
    border: 1px solid var(--c-line2, #363a4f);
    border-radius: 9px;
    color: var(--c-muted, #6c7086);
    font-size: 11px;
    padding: 4px 10px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    transition: background 150ms, color 150ms, border-color 150ms;
  }

  .add-group-btn:hover,
  .note-btn:hover,
  .hide-toggle:hover,
  .archive-toggle:hover {
    background: var(--c-panel2, #2a2e3f);
    color: var(--c-ink2, #cdd6f4);
  }

  .hide-toggle.active {
    background: var(--c-line, #363a4f);
    color: var(--c-ink, #cdd6f4);
    border-color: var(--c-accent, #b4befe);
  }

  .archive-toggle.back {
    margin-left: auto;
  }

  /* Muted has to look chosen, not broken: same weight as an active chip, duller colour. */
  .sound-toggle.muted {
    color: #f38ba8;
    border-color: #f38ba8;
  }

  .new-group-row {
    display: flex;
    gap: 6px;
    padding: 0 4px 8px;
    align-items: center;
  }

  .new-group-row input {
    flex: 1;
    background: var(--c-panel2, #363a4f);
    border: 1px solid var(--c-line, #454a60);
    border-radius: 8px;
    padding: 6px 10px;
    color: var(--c-ink, #cdd6f4);
    font-size: 13px;
  }

  .new-group-row button {
    background: var(--c-panel2, #363a4f);
    border: 1px solid var(--c-line, #454a60);
    border-radius: 8px;
    color: var(--c-ink, #cdd6f4);
    font-size: 12px;
    padding: 6px 10px;
    cursor: pointer;
  }

  .new-group-row button:hover {
    background: var(--c-line, #454a60);
  }

  .habit-list-inner {
    flex: 1;
    overflow-y: auto;
    min-height: 0;
    /* Trailing room so the last card clears the bottom bar instead of being sliced
       in half by the scroll edge. */
    padding-bottom: 12px;
    overscroll-behavior: contain;
  }

  .list-footer {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 8px 2px 4px;
  }

  .empty-archive {
    text-align: center;
    color: #6c7086;
    font-size: 13px;
    padding: 24px 0;
  }

  @media (max-width: 899px) {
    .add-group-btn,
    .note-btn,
    .hide-toggle,
    .archive-toggle {
      font-size: 13px;
      padding: 6px 10px;
      line-height: 1.3;
    }
  }

  .archived-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 10px 8px;
    margin: 4px 0;
    background: #232636;
    border: 1px solid #363a4f;
    border-radius: 12px;
    opacity: 0.7;
  }

  .archived-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .archived-desc {
    font-size: 13px;
    font-weight: 600;
    color: #e0e2e8;
  }

  .archived-group {
    font-size: 10px;
    color: #6c7086;
  }

  .archived-actions {
    display: flex;
    gap: 6px;
    flex-shrink: 0;
  }

  .unarchive-btn, .perm-delete-btn {
    background: #363a4f;
    border: 1px solid #454a60;
    border-radius: 8px;
    color: #cdd6f4;
    font-size: 11px;
    padding: 6px 10px;
    cursor: pointer;
  }

  .unarchive-btn:hover {
    background: #454a60;
  }

  .perm-delete-btn {
    color: #f38ba8;
    border-color: #f38ba8;
  }

  .perm-delete-btn:hover {
    background: #f38ba8;
    color: #1e1e2e;
  }

  .habit-columns {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
    align-items: stretch;
  }

  .habit-column {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .group-section {
    position: relative;
    margin-bottom: 12px;
    border-radius: 17px;
    background: var(--c-panel, #1b1e29);
    border: 1px solid var(--c-line2, #232736);
    overflow: hidden;
    box-shadow: 0 12px 30px rgba(4, 6, 12, 0.18);
    min-width: 0;
  }

  .group-section.dragging {
    opacity: 0.35;
  }

  /* Insertion marker lives inside the card edges, not in layout flow: an
     in-flow placeholder before the first card shifts it under the cursor,
     which makes the drop target flip between the card and the column. */
  .group-section.drop-before::before,
  .group-section.drop-after::after {
    content: '';
    position: absolute;
    left: 8px;
    right: 8px;
    height: 3px;
    border-radius: 999px;
    background: var(--c-accent, #b4befe);
    box-shadow: 0 0 10px color-mix(in srgb, var(--c-accent, #b4befe) 75%, transparent);
    pointer-events: none;
    z-index: 3;
  }

  .group-section.drop-before::before {
    top: 2px;
  }

  .group-section.drop-after::after {
    bottom: 2px;
  }

  .group-section.drop-target {
    background: color-mix(in srgb, var(--c-accent, #b4befe) 6%, var(--c-panel, #1b1e29));
  }

  .group-header {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 12px 13px 10px;
    cursor: grab;
    user-select: none;
    border-bottom: 1px solid var(--c-line2, #232736);
    background: linear-gradient(
      180deg,
      color-mix(in srgb, var(--gc, var(--c-accent, #cba6f7)) 16%, transparent),
      color-mix(in srgb, var(--gc, var(--c-accent, #cba6f7)) 6%, transparent)
    );
    transition: background 150ms;
  }

  .group-header:hover {
    background: linear-gradient(
      180deg,
      color-mix(in srgb, var(--gc, var(--c-accent, #cba6f7)) 20%, transparent),
      color-mix(in srgb, var(--gc, var(--c-accent, #cba6f7)) 8%, transparent)
    );
  }

  .group-header:active {
    cursor: grabbing;
  }

  .group-drag-handle {
    display: none;
  }

  .group-icon {
    width: 28px;
    height: 28px;
    flex: none;
    border-radius: 9px;
    display: grid;
    place-items: center;
    background: color-mix(in srgb, var(--gc, var(--c-accent, #cba6f7)) 24%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--gc, var(--c-accent, #cba6f7)) 20%, transparent);
    font-size: 15px;
    line-height: 1;
  }

  .group-name {
    font-family: 'IBM Plex Serif', Georgia, serif;
    font-size: 14px;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--c-ink, #e6e9f2);
    flex: 1;
    min-width: 0;
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .group-name-input {
    flex: 1;
    background: var(--c-panel2, #202431);
    border: 1px solid var(--c-accent, #b4befe);
    border-radius: 6px;
    padding: 4px 8px;
    color: var(--c-ink, #cdd6f4);
    font-size: 13px;
    font-weight: 600;
  }

  .group-count {
    font-size: 10px;
    font-weight: 600;
    color: var(--c-ink2, #a7adc0);
    background: color-mix(in srgb, var(--c-ink, #e6e9f2) 7%, transparent);
    border-radius: 99px;
    padding: 1px 7px;
    flex: none;
  }

  .group-chevron,
  .group-menu-btn {
    background: none;
    border: none;
    color: var(--c-muted, #70778d);
    cursor: pointer;
    display: grid;
    place-items: center;
    border-radius: 6px;
  }

  .group-chevron {
    font-size: 10px;
    padding: 2px 4px;
  }

  .group-menu-btn {
    font-size: 16px;
    cursor: pointer;
    padding: 2px 6px;
    line-height: 1;
  }

  .group-chevron:hover,
  .group-menu-btn:hover {
    background: var(--c-panel2, #202431);
    color: var(--c-ink2, #a7adc0);
  }

  .group-menu {
    display: flex;
    gap: 6px;
    padding: 4px 13px 10px;
  }

  .group-menu button {
    background: var(--c-panel2, #202431);
    border: 1px solid var(--c-line, #2a2f3f);
    border-radius: 6px;
    color: var(--c-ink2, #a7adc0);
    font-size: 11px;
    padding: 4px 8px;
    cursor: pointer;
  }

  .group-menu button:hover {
    background: var(--c-line, #2a2f3f);
    color: var(--c-ink, #e6e9f2);
  }

  .icon-color-picker {
    padding: 8px;
    margin: 0 10px 10px;
    background: var(--c-bg, #11131a);
    border: 1px solid var(--c-line2, #232736);
    border-radius: 8px;
  }

  .picker-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 6px;
  }

  .picker-row:last-child {
    margin-bottom: 0;
  }

  .picker-icons {
    max-height: 116px;
    overflow-y: auto;
    padding-right: 4px;
    scrollbar-width: thin;
    scrollbar-color: var(--c-line, #454a60) transparent;
  }

  .picker-icon {
    width: 28px;
    height: 28px;
    border-radius: 6px;
    border: 1px solid var(--c-line, #454a60);
    background: var(--c-panel2, #202431);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 14px;
    cursor: pointer;
    color: var(--c-ink2, #a7adc0);
  }

  .picker-icon.active {
    border-color: var(--c-accent, #b4befe);
    background: var(--c-line, #2a2f3f);
  }

  .picker-color {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: 2px solid transparent;
    cursor: pointer;
  }

  .picker-color.active {
    border-color: var(--c-ink, #cdd6f4);
    box-shadow: 0 0 0 2px var(--c-bg, #1e1e2e);
  }

  .habit-wrapper {
    cursor: grab;
    user-select: none;
    position: relative;
    transition: background 200ms ease;
  }

  .habit-wrapper ~ .habit-wrapper {
    border-top: 1px solid rgba(255, 255, 255, 0.045);
  }

  .habit-wrapper:active {
    cursor: grabbing;
  }

  .habit-wrapper.dragging {
    opacity: 0.25;
  }

  .habit-wrapper.drop-target {
    background: color-mix(in srgb, var(--c-accent, #b4befe) 8%, transparent);
  }

  .drag-ghost {
    position: absolute;
    inset: 0;
    pointer-events: none;
    opacity: 0.15;
    background: var(--c-accent, #b4befe);
    border-radius: 8px;
    border: 1px solid color-mix(in srgb, var(--c-accent, #b4befe) 30%, transparent);
  }

  .drop-ghost {
    padding: 8px 12px;
    margin: 4px 0;
    background: color-mix(in srgb, var(--c-accent, #b4befe) 10%, transparent);
    border: 1px dashed color-mix(in srgb, var(--c-accent, #b4befe) 40%, transparent);
    border-radius: 8px;
    color: var(--c-accent, #b4befe);
    font-size: 14px;
    pointer-events: none;
    opacity: 0.7;
  }

  @media (min-width: 900px) {
    .habit-list {
      padding: 0;
    }

    .habit-list.page-scroll {
      flex: none;
      overflow: visible;
    }

    .habit-list.page-scroll .habit-list-inner {
      overflow: visible;
    }

    .habit-list.external-header .habit-list-header {
      display: none;
    }

    .chip-label {
      display: inline;
    }

    .list-footer {
      display: none;
    }

    .habit-list-header {
      padding: 0 0 12px;
      gap: 10px;
      flex-wrap: wrap;
      overflow-x: visible;
    }

    .header-left,
    .header-toggles {
      gap: 8px;
    }

    .add-group-btn,
    .note-btn,
    .hide-toggle,
    .archive-toggle {
      font-size: 11px;
      height: 32px;
      padding: 0 11px;
      border-radius: 9px;
      border-color: var(--c-line2, #232736);
      background: var(--c-panel, #1b1e29);
      color: var(--c-ink2, #a7adc0);
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }

    .add-group-btn:hover,
    .note-btn:hover,
    .hide-toggle:hover,
    .archive-toggle:hover {
      background: var(--c-panel2, #202431);
      color: var(--c-ink, #e6e9f2);
    }

    .hide-toggle.active {
      background: var(--c-panel, #1b1e29);
      color: var(--c-ink, #e6e9f2);
      border-color: var(--c-line, #2a2f3f);
    }

    .signout-btn {
      display: none;
    }

    .new-group-row {
      padding: 0 0 12px;
      gap: 8px;
    }

    .new-group-row input {
      font-size: 13px;
      padding: 9px 12px;
    }

    .new-group-row button {
      font-size: 12px;
      padding: 9px 12px;
    }

    .habit-list-inner {
      padding-right: 4px;
      padding-bottom: 16px;
    }

    .habit-columns {
      grid-template-columns: repeat(var(--habit-cols, 1), minmax(0, 1fr));
      gap: 10px;
      align-items: start;
    }

    .habit-column {
      min-height: 80px;
      border-radius: 16px;
      transition: background 140ms, box-shadow 140ms;
    }

    .habit-columns.dragging-group .habit-column {
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.05);
    }

    .habit-column.drop-target {
      background: color-mix(in srgb, var(--c-accent, #cba6f7) 4.5%, transparent);
      box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--c-accent, #cba6f7) 55%, transparent);
    }

    .drop-ghost {
      margin-bottom: 12px;
    }

    .group-section {
      margin-bottom: 14px;
      padding: 0;
      background: var(--c-panel, #1b1e29);
      border: 1px solid var(--c-line2, #232736);
      border-radius: 17px;
      min-width: 0;
    }

    .group-section.is-empty {
      display: none;
    }

    .group-header {
      padding: 11px 11px 10px;
      gap: 8px;
    }

    .group-name {
      font-size: 14px;
    }

    .group-icon {
      width: 26px;
      height: 26px;
      font-size: 14px;
    }

    .group-count {
      font-size: 10px;
    }

    .group-chevron {
      font-size: 11px;
    }

    .group-menu-btn {
      font-size: 18px;
    }

    .habit-wrapper {
      border-radius: 0;
    }

    .archived-row {
      padding: 14px 16px;
      margin: 6px 0;
      border-radius: 14px;
      background: var(--c-panel, #1b1e29);
      border-color: var(--c-line2, #232736);
    }

    .archived-desc {
      font-size: 14px;
      color: var(--c-ink, #e6e9f2);
    }

    .unarchive-btn,
    .perm-delete-btn {
      font-size: 12px;
      padding: 8px 12px;
      background: var(--c-panel2, #202431);
      border-color: var(--c-line, #2a2f3f);
      color: var(--c-ink2, #a7adc0);
    }

    .empty-archive {
      font-size: 14px;
      padding: 40px 0;
      color: var(--c-muted, #70778d);
    }
  }
</style>
