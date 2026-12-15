/**
 * mergeEdit — an edit form's resource, laid over the original it edits.
 *
 * The Chart Review edit dialogs build a fresh resource from their form
 * fields. Saved as-is, that rebuilt resource replaced the original in HAPI
 * and dropped everything the form never showed: encounter links, evidence,
 * identifiers, extensions. Laying the form's fields over the original keeps
 * those. `ownedKeys` are the fields the form controls and may leave out on
 * purpose (a cleared severity, a removed abatement date): when the form
 * omits one of those, it is removed from the result rather than kept.
 */
export const mergeEdit = (original, edited, ownedKeys = []) => {
  if (!original || !original.id) return edited;
  const merged = { ...original, ...edited };
  ownedKeys.forEach((key) => {
    if (!(key in edited)) delete merged[key];
  });
  return merged;
};

export default mergeEdit;
