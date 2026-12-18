import { SectionRoutes } from "~/components/SectionRoutes";
import { useSessionInfo } from "~/hooks/useSessionInfo";
import { productTabs } from "~/lib/sectionNavigation";

export default function ProductsShell() {
  const session = useSessionInfo();
  return <SectionRoutes scope="products.content" tabs={productTabs(session)} />;
}
