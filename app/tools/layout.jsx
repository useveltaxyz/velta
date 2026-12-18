import { SiteNav } from '../site-nav.jsx';
export const metadata = {
  title: 'Velta tools — The money layer for AI agents.',
  description: 'Read-only tools and MCP for Velta, the money layer for AI agents. Public free tier live. No fee, ever. Top-ups are not live yet.',
};
export default function ToolsLayout({ children }) {
  return (<>
    <SiteNav current="/tools" />
    <div className="tools-wrap">{children}</div>
  </>);
}
