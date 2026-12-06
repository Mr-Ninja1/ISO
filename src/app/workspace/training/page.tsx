import { SearchParamsBoundary } from "@/components/SearchParamsBoundary";
import { TrainingPausedPageClient } from "@/components/TrainingPausedPageClient";

export default function WorkspaceTrainingPage() {
  return (
    <SearchParamsBoundary quiet>
      <TrainingPausedPageClient />
    </SearchParamsBoundary>
  );
}
