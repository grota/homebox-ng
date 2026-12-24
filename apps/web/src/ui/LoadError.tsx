// What a page shows when its query failed. Without it the page falls through to its
// empty state, and an outage reads as "you have no items".
export function LoadError({ error }: { error?: { message: string } | null }) {
  if (!error) return null
  return (
    <p role="alert" className="text-danger">
      Could not load this page: {error.message}
    </p>
  )
}
