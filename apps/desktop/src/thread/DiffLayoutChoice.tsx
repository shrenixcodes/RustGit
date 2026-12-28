import { SegmentedControl, type SegmentOption } from "../components/SegmentedControl";
import type { DiffLayout } from "../features/changes/diffModel";
import { useUi } from "../stores/ui";

const LAYOUTS: readonly SegmentOption<DiffLayout>[] = [
  { value: "unified", label: "Unified" },
  { value: "split", label: "Split" },
];

/** One column or two, for every diff in the app. */
export function DiffLayoutChoice() {
  const layout: DiffLayout = useUi((state) => state.reviewLayout);
  const setLayout = useUi((state) => state.setReviewLayout);
  return <SegmentedControl label="Diff layout" options={LAYOUTS} value={layout} onChange={setLayout} />;
}
