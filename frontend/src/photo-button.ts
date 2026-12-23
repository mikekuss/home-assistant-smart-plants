// The button of a photo on the timeline, or of the entry that holds it where
// only the entry's first photo shows.
export function photoButton(root: ParentNode | null | undefined, photoId: string): HTMLElement | null {
  const id = CSS.escape(photoId);
  return root?.querySelector<HTMLElement>(`.tl [data-photo="${id}"]`) ?? root?.querySelector<HTMLElement>(`.tl [data-photos~="${id}"] .tl-photos button`) ?? null;
}
