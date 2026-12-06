import { featurePausedResponse } from "@/lib/featurePausedResponse";

export function GET() {
  return featurePausedResponse("Folder suggestions");
}
