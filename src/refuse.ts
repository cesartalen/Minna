/** What is dragged in from another program and nobody takes is refused. The browser would open it in the place of the page. */
for (const what of ["dragover", "drop"] as const)
  addEventListener(what, (e) => {
    const files = e.dataTransfer?.types.includes("Files");
    if (e.defaultPrevented || (!files && ((e.target as HTMLElement).isContentEditable || (e.target as Element).closest?.("input, textarea")))) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "none";
  });
