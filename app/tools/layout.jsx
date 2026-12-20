import { SiteNav } from '../site-nav.jsx';
export const metadata = {
  title: 'Velta tools — The money layer for AI agents.',
  description: 'Read-only tools and MCP for Velta, the money layer for AI agents. Free to use: Velta pays for every call. No top-ups, no payments, no fees.',
};
export default function ToolsLayout({ children }) {
  return (<>
    <SiteNav current="/tools" />
    <div className="tools-wrap">{children}</div>
  </>);
}
