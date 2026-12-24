import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { trpc } from '../../api/trpc'
import { Badge, Button, buttonClasses, cn, PhotoViewer } from '../../ui'
import { usePhotoIndex } from '../../lib/photoIndex'
import { PhotoEditor } from '../upload/PhotoEditor'
import { ManualUnpackModal } from '../drafts/ManualUnpackModal'
import { ItemForm } from './ItemForm'
import { ItemPanel } from './ItemPanel'
import { useTrashConfirmation } from '../../lib/settings/useUserSettings'

// A stable empty array, so `usePhotoIndex`'s memo does not see a new one every
// render while the query is still loading.
const NO_PHOTOS: never[] = []

// The item surface: where an item is met in full, and the only place its photos
// are both browsed and acted on (ADR-0005). It is a page rather than an overlay
// so the editor and the manual-unpack modal open over it exactly as they always
// have, with no stacked dialogs and no index to carry across a close and reopen.
//
// All mutations invalidate `items.get`/`items.list` rather than patching local
// state, so the carousel reflects `isPrimary` and deletions from one source — and
// `usePhotoIndex` deliberately does not try to compensate for the list shrinking,
// because that shrinking *is* the desired "land on the next photo".
export function ItemDetail() {
  const { id } = useParams()
  const itemId = Number(id)
  const navigate = useNavigate()
  const location = useLocation()
  // The edit form is this surface at its own URL (ADR-0011), so the route decides
  // whether it is up — not component state. That is what makes a refresh land back in
  // the form, and Back leave it.
  const editing = location.pathname.endsWith('/edit')
  const utils = trpc.useUtils()
  // Whether this user wants to be asked before a move-to-trash.
  const askTrash = useTrashConfirmation()
  const { data: item, isLoading, error: loadError } = trpc.items.get.useQuery({ id: itemId })

  // Every mutation below re-reads the item, which is what the carousel renders.
  const refresh = useCallback(() => {
    utils.items.list.invalidate()
    void utils.items.get.invalidate({ id: itemId })
  }, [utils, itemId])

  const unpack = trpc.unpack.run.useMutation({
    onSuccess: (result) => {
      void utils.drafts.list.invalidate()
      navigate(`/drafts?detected=${result.detected}`)
    },
  })
  const manualUnpack = trpc.unpack.manual.useMutation()
  const setPrimary = trpc.images.setPrimary.useMutation({ onSuccess: refresh })
  const deleteImage = trpc.images.delete.useMutation({ onSuccess: refresh })
  const trashItem = trpc.items.trash.useMutation({
    onSuccess: () => {
      utils.items.list.invalidate()
      navigate('/items')
    },
  })

  const [panelOpen, setPanelOpen] = useState(false)
  // `path` is the rendition the editor opens, so the two Edit actions differ only
  // in what they hand it.
  const [editingImage, setEditingImage] = useState<{ id: number; path: string } | null>(null)
  // Manual unpack draws on the file the *server* will crop — `originalPath`, not
  // the edited rendition. Drawing on the edited rendition would put the boxes in
  // a different coordinate space from the pixels being cut, and every crop would
  // be off by whatever the edit changed.
  const [manualImage, setManualImage] = useState<{ imageId: number; originalPath: string } | null>(null)
  // The photo an upload just created, so the carousel can move to it once the
  // refetch has actually delivered it.
  const [pendingPhoto, setPendingPhoto] = useState<number | null>(null)

  const { photos, index, current, setIndex, next, previous, canCycle } = usePhotoIndex(
    item?.images ?? NO_PHOTOS,
    itemId,
  )

  // Captured once, deliberately: entering and leaving the edit form rewrites this URL,
  // so from the moment it does, `location.key` says nothing about how the surface was
  // reached — and a cold deep link would take `navigate(-1)` straight out of the app.
  const arrivedCold = useRef(location.key === 'default')

  const close = useCallback(() => {
    // Back when there is somewhere to go back to: the catalog keeps its search and
    // facets in the URL, and a bare `/items` would silently reset a filtered view.
    if (!arrivedCold.current) navigate(-1)
    else navigate('/items')
  }, [navigate])

  // Back out the way we came in. The form's entry was pushed from the surface, so `-1`
  // lands on the surface and the surface's own close then reaches the catalog in one
  // press. A cold deep link has nothing to go back to, so that case replaces instead.
  // Exiting with `replace` from an in-app arrival left the surface's entry underneath —
  // the same item twice in history — and that is what made its Close take two presses.
  const leaveEdit = useCallback(() => {
    if (arrivedCold.current) navigate(`/items/${itemId}`, { replace: true })
    else navigate(-1)
  }, [itemId, navigate])

  // The surface's own keys. The arrows pan only while the stage can pan (focus
  // inside it and the navigator up, meaning the photo overflows); everywhere
  // else Left/Right step, because a fitted pan is a no-op and off-stage the
  // arrows otherwise do nothing at all. Up/Down stay pan-only: there is no
  // vertical stepping to hand them to.
  //
  // Capture phase, and "is an overlay up?" asked of the DOM rather than of this
  // component's state. Both parts are load-bearing and neither is a style choice:
  // Radix handles Escape on the *document*, so by the time an Escape has bubbled
  // back out to `window` the dialog is already unmounted and this component has
  // re-rendered with `editingImage === null`. A guard reading that state sees
  // "no overlay is open" and closes the surface underneath the dialog it just
  // dismissed — which is exactly what it did. `window`'s capture phase runs
  // before `document`'s, so the dialog is still there to be found; `role="dialog"`
  // is what every `Modal` renders (Radix's `Dialog.Content`).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return
      // The edit form replaces the surface, so while it is up Escape belongs to
      // *it* — it does the same thing its own Close button does. Without this the
      // surface's Escape ran instead and took the user back to the catalog,
      // losing the item they were editing. The photo keys go quiet with it: there
      // is no photo on screen to move between.
      if (editing) {
        if (event.key === 'Escape') leaveEdit()
        return
      }
      if (event.key === 'Escape') close()
      // `next`/`previous` rather than `setIndex(index ± 1)`: the carousel wraps,
      // and an arithmetic step off the front would clamp to 0 and stop.
      else if (event.key === 'PageDown' && canCycle) next()
      else if (event.key === 'PageUp' && canCycle) previous()
      else if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && canCycle) {
        // The navigator is the overflow signal, asked of the DOM like the dialog
        // guard above: it renders only while the photo overflows the pane.
        const target = event.target instanceof HTMLElement ? event.target : null
        const panning = target?.closest('[data-photo-stage]') != null && document.querySelector('[aria-label="Photo navigator"]') != null
        if (!panning) {
          event.preventDefault()
          if (event.key === 'ArrowRight') next()
          else previous()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [close, editing, canCycle, next, previous, leaveEdit])

  // Moving to a photo that does not exist yet would set the index past the end,
  // and the clamp would land on nothing. Wait for the refetch that follows the
  // upload to actually contain it.
  useEffect(() => {
    if (pendingPhoto == null) return
    const at = photos.findIndex((photo) => photo.id === pendingPhoto)
    if (at < 0) return
    setIndex(at)
    setPendingPhoto(null)
  }, [pendingPhoto, photos, setIndex])

  if (isLoading || !item) {
    return (
      <div className="flex h-dvh flex-col bg-bg text-text">
        <div className="flex justify-end border-b border-border bg-surface px-3 py-2">
          <Button onClick={close}>Close</Button>
        </div>
        <p className="grid flex-1 place-items-center text-text-muted">
          {isLoading
            ? 'Loading…'
            : loadError && loadError.data?.code !== 'NOT_FOUND'
              ? `Could not load this item: ${loadError.message}`
              : 'Item not found'}
        </p>
      </div>
    )
  }

  // Editing replaces the surface rather than covering it, as it did on the page
  // this replaces. The surface has no Shell above it any more, so the frame and
  // its way out come with it.
  if (editing) {
    return (
      <div className="flex h-dvh flex-col overflow-y-auto bg-bg text-text">
        <div className="flex items-center gap-2 border-b border-border bg-surface px-3 py-2">
          <span className="truncate font-semibold lg:hidden">{item.name}</span>
          <Button className="ml-auto" onClick={leaveEdit}>
            Close
          </Button>
        </div>
        <div className="mx-auto w-full max-w-3xl p-4">
          <ItemForm
            item={item}
            onSaved={() => {
              leaveEdit()
              refresh()
            }}
            onCancel={leaveEdit}
          />
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-dvh flex-col bg-bg text-text">
      {/* Sticky, not merely first: entering from a scrolled-down list can park
          the document itself scrolled (no scroll reset on navigation, and on
          mobile `body{min-height:100vh}` vs this `h-dvh` root leaves a real
          scroll range for the URL-bar gap) — and the photo viewer below is
          `touch-none`, so fingers on the photo cannot scroll back. Pinned, the
          bar survives whatever offset the page arrives with. */}
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-surface px-3 py-2">
        {/* The panel carries the name from `lg` up; below that it is behind a
            toggle, so the top bar has to say what is on screen. */}
        <span className="truncate font-semibold lg:hidden">{item.name}</span>
        {/* The counter and its arrows, centred. The badge is positioned out of the
            flow rather than laid out in it: anything that participates would widen
            the thing being centred and push the counter left, so the arrows sat in
            one place on the primary photo and another on every other one — which
            reads as the controls jumping when you page through.

            So the run is its own positioning context and the badge is `absolute` to
            the right of it. It stays visually trailing the right arrow — which is
            the requirement — while the centred box is the same width whether or not
            the badge is there. */}
        <div className="flex flex-1 flex-wrap items-center justify-center">
          {current && (
            <div className="relative flex items-center gap-1">
              <Button size="sm" variant="ghost" aria-label="Previous photo" disabled={!canCycle} onClick={previous}>
                ‹
              </Button>
              <span className="text-sm tabular-nums">
                {index + 1} of {photos.length}
              </span>
              <Button size="sm" variant="ghost" aria-label="Next photo" disabled={!canCycle} onClick={next}>
                ›
              </Button>
              {/* `Set primary` is absent on the primary photo, so this is what keeps
                  "which one is the cover" answerable without paging through. With a
                  single photo there is nothing to distinguish, so no badge. */}
              {current.isPrimary && photos.length > 1 && (
                <>
                  {/* Responsive classes live on the wrapper: `Badge` paints its own
                      `inline-block`, which beats a caller's `hidden` (`ui/cn`). */}
                  <span className="absolute left-full ml-1 hidden sm:inline-block">
                    <Badge>Primary</Badge>
                  </span>
                  <span className="absolute left-full ml-1 sm:hidden">
                    <Badge aria-label="Primary">
                      <span aria-hidden="true">★</span>
                    </Badge>
                  </span>
                </>
              )}
            </div>
          )}
        </div>
        <Button size="sm" className="lg:hidden" aria-expanded={panelOpen} onClick={() => setPanelOpen((open) => !open)}>
          {panelOpen ? 'Hide details' : 'Details'}
        </Button>
        <Button onClick={close}>Close</Button>
      </header>

      <div className="flex min-h-0 flex-1">
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1">
            {current ? (
              // Keyed by photo id so the zoom, the pan and the load state are the
              // new photo's rather than the previous one's.
              <PhotoViewer
                key={current.id}
                src={'/file/' + (current.editedPath ?? current.originalPath)}
                alt={item.name}
                // A finger swipe steps exactly like the arrow keys do: only the
                // host knows whether there is a next photo, so no callback when
                // there isn't. Leftward travel reveals the next photo, like the
                // card swipe and the scroll strip agree.
                onSwipe={canCycle ? (direction) => (direction === 'left' ? next() : previous()) : undefined}
              />
            ) : (
              <p className="grid h-full place-items-center text-text-muted">No photos yet.</p>
            )}
            {/* Detection through any provider takes seconds, and the navigation to
                the drafts page only happens on success — so without this there is
                no sign anything is running at all. */}
            {unpack.isPending && (
              <p role="status" className="pointer-events-none absolute inset-0 grid place-items-center bg-black/60 text-sm text-white">
                Unpacking…
              </p>
            )}
          </div>

          {/* A failed run stays on the surface — the navigation happens on
              success — so without this the failure would be silent. */}
          {unpack.error && (
            <p role="alert" className="bg-surface px-3 py-2 text-danger">
              {unpack.error.message}
            </p>
          )}

          {current && (
            <div className="flex flex-wrap items-center gap-2 border-t border-border bg-surface px-3 py-2">
              <Button onClick={() => setEditingImage({ id: current.id, path: current.editedPath ?? current.originalPath })}>
                Edit photo
              </Button>
              {/* Edits stack on the last edit, so "Edit original photo" only
                  exists once there is an original to go back from — otherwise it
                  is the button beside it under a second name. */}
              {current.editedPath && (
                <>
                  <Button onClick={() => setEditingImage({ id: current.id, path: current.originalPath })}>
                    Edit original photo
                  </Button>
                  {/* An <a>, not a Button — it opens the file in a new tab, which
                      a <button> cannot. This is the UI's only route to the
                      unedited file, and the only reason the rendition above is
                      separate from the path it displays. */}
                  <a
                    href={'/file/' + current.originalPath}
                    target="_blank"
                    rel="noreferrer"
                    className={cn(buttonClasses(), 'no-underline')}
                  >
                    Open original
                  </a>
                </>
              )}
              {!current.isPrimary && (
                <Button
                  disabled={setPrimary.isPending}
                  onClick={() => setPrimary.mutate({ itemId: item.id, imageId: current.id })}
                >
                  Set primary
                </Button>
              )}
              <Button disabled={unpack.isPending} onClick={() => unpack.mutate({ kind: 'item', imageId: current.id })}>
                Auto unpack this photo
              </Button>
              <Button onClick={() => setManualImage({ imageId: current.id, originalPath: current.originalPath })}>
                Manual unpack this photo
              </Button>
              {/* A photo is not trashable, so this is permanent (ADR-0004). */}
              <Button
                variant="danger"
                disabled={deleteImage.isPending}
                onClick={() => {
                  if (confirm('Delete this photo?')) deleteImage.mutate({ id: current.id })
                }}
              >
                Delete photo
              </Button>
            </div>
          )}
        </main>

        <ItemPanel
          item={item}
          open={panelOpen}
          onClose={() => setPanelOpen(false)}
          onEdit={() => navigate(`/items/${itemId}/edit`)}
          onTrash={() => {
            // The one trash site outside the list pages, and it follows the same
            // preference: `useTrashConfirmation` is what "ask me first" means.
            if (askTrash(`Move "${item.name}" to the trash?`)) trashItem.mutate({ id: itemId })
          }}
          onPhotoAdded={setPendingPhoto}
        />
      </div>

      {editingImage && (
        <PhotoEditor image={editingImage} itemId={item.id} open onClose={() => setEditingImage(null)} />
      )}

      {manualImage && (
        <ManualUnpackModal
          src={'/file/' + manualImage.originalPath}
          onClose={() => setManualImage(null)}
          onSubmit={async (regions) => {
            // Throws on failure, which the modal shows and keeps the drawing for.
            const result = await manualUnpack.mutateAsync({ imageId: manualImage.imageId, regions })
            setManualImage(null)
            // Same convention as the auto path: navigate on the *result*, so a
            // run that yields nothing is not silent here either.
            void utils.drafts.list.invalidate()
            navigate(`/drafts?detected=${result.detected}`)
          }}
        />
      )}
    </div>
  )
}
