import { useState, type ReactNode } from "react";
import { Tabs, TabList, Tab, TabPanel } from "react-aria-components";
import ChevronUp from "@carbon/icons-react/es/ChevronUp";
import ChevronDown from "@carbon/icons-react/es/ChevronDown";
import { EditorIconButton } from "./EditorIconButton";
import { text, type GaebLocale } from "../messages";

export type GaebWorkflowTools = {
  actions?: ReactNode;
  documents?: ReactNode;
  administration?: ReactNode;
  history?: ReactNode;
};

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="gaeb-ribbon-group" role="group" aria-label={label}>
      <div className="gaeb-ribbon-group-controls">{children}</div>
      <span className="gaeb-ribbon-group-label" aria-hidden="true">
        {label}
      </span>
    </div>
  );
}

export function GaebRibbon(props: {
  locale: GaebLocale;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  file: ReactNode;
  output: ReactNode;
  outputFirst?: boolean;
  workflow?: GaebWorkflowTools;
  derivation?: ReactNode;
  planned?: ReactNode;
  history: ReactNode;
  formatting: ReactNode;
  canEdit: boolean;
  canEditHierarchy: boolean;
  position: ReactNode;
  deleteSelection: ReactNode;
  section: ReactNode;
  paragraph: ReactNode;
  takeoff?: ReactNode;
  measurementMode?: boolean;
  attachments?: ReactNode;
  navigation: ReactNode;
  fields: ReactNode;
  review: ReactNode;
  quick: ReactNode;
  presence: ReactNode;
}) {
  const [selected, setSelected] = useState<string>("home");
  const collapsed = props.collapsed;
  const setCollapsed = props.onCollapsedChange;
  const { actions, documents, administration, history: workflowHistory } = props.workflow ?? {};
  const hasWorkflow = !!(actions || documents || administration);
  const activeTab = (selected === "workflow" && !hasWorkflow) || (selected === "insert" && !props.canEdit)
    ? "home"
    : selected;
  const t = (de: string, en: string) => text(props.locale, de, en);
  const tabs = [
    ["file", t("Datei", "File")],
    ["home", t("Start", "Home")],
    ...(props.canEdit ? [["insert", t("Einfügen", "Insert")]] : []),
    ["view", t("Ansicht", "View")],
    ...(hasWorkflow ? [["workflow", t("Vorgang", "Workflow")]] : []),
  ];
  return (
    <header className="gaeb-toolbar gaeb-office-ribbon">
      <Tabs
        selectedKey={activeTab}
        onSelectionChange={(key) => {
          setSelected(String(key));
          setCollapsed(false);
        }}
      >
        <div className="gaeb-ribbon-top">
          <TabList
            aria-label={t("Menüband", "Ribbon")}
            className="gaeb-ribbon-tabs"
          >
            {tabs.map(([id, label]) => (
              <Tab
                key={id}
                id={id}
                className="gaeb-ribbon-tab"
                onPress={() => setCollapsed(false)}
              >
                {label}
              </Tab>
            ))}
          </TabList>
          <div className="gaeb-ribbon-quick">
            {props.presence}
            <div
              className="gaeb-ribbon-history"
              role="group"
              aria-label={t("Schnellzugriff", "Quick access")}
            >
              {props.history}
            </div>
            {props.quick}
            <EditorIconButton
              label={
                collapsed
                  ? t("Menüband ausklappen", "Expand ribbon")
                  : t("Menüband einklappen", "Collapse ribbon")
              }
              icon={collapsed ? ChevronDown : ChevronUp}
              aria-expanded={!collapsed}
              onClick={() => setCollapsed(!collapsed)}
            />
          </div>
        </div>
        <div className="gaeb-ribbon-content" hidden={collapsed}>
          <TabPanel id="file" className="gaeb-ribbon-panel">
            <Group label={t("Dokument", "Document")}>
              {props.output}
              {props.file}
            </Group>
            {props.attachments && (
              <Group label={t("Anlagen", "Attachments")}>
                {props.attachments}
              </Group>
            )}
          </TabPanel>
          <TabPanel id="home" className="gaeb-ribbon-panel" data-ribbon-home>
            {props.derivation && (
              <Group label={t("Folgedokumente", "Follow-on documents")}>{props.derivation}</Group>
            )}
            {(actions || workflowHistory) && (
              <Group label={t("Vorgang", "Workflow")}>
                {actions}
                {workflowHistory}
              </Group>
            )}
            {documents && (
              <Group label={t("Zugehörige Dateien", "Related files")}>{documents}</Group>
            )}
            {props.outputFirst && <Group label={t("Ausgabe", "Output")}>{props.output}</Group>}
            {props.measurementMode && props.takeoff && (
              <Group label={t("Aufmaß", "Measurement")}>{props.takeoff}</Group>
            )}
            {!props.measurementMode && (
              <>
                {props.canEditHierarchy && (
                  <Group label={t("Positionen", "Items")}>
                    {props.position}
                    {props.section}
                    {props.deleteSelection}
                  </Group>
                )}
                {props.canEdit && (
                  <Group label={t("Text", "Text")}>
                    {props.formatting}
                    {props.paragraph}
                  </Group>
                )}
                {props.canEdit && props.takeoff && (
                  <Group label={t("Kalkulation", "Costing")}>
                    {props.takeoff}
                  </Group>
                )}
              </>
            )}
            <Group label={t("Ansicht", "View")}>{props.navigation}{props.review}</Group>
            {!props.outputFirst && <Group label={t("Ausgabe", "Output")}>{props.output}</Group>}
            {props.planned && (
              <Group label={t("Weitere Werkzeuge", "More tools")}>{props.planned}</Group>
            )}
          </TabPanel>
          {props.canEdit && <TabPanel id="insert" className="gaeb-ribbon-panel">
            {!props.measurementMode && (
              <>
                {props.canEditHierarchy && (
                  <Group label={t("Gliederung", "Outline")}>
                    {props.position}
                    {props.section}
                  </Group>
                )}
                <Group label={t("Text", "Text")}>{props.paragraph}</Group>
              </>
            )}
            {props.takeoff && (
              <Group label={t("Aufmaß", "Measurement")}>{props.takeoff}</Group>
            )}
          </TabPanel>}
          {hasWorkflow && (
            <TabPanel id="workflow" className="gaeb-ribbon-panel">
              {actions && <Group label={t("Vorgang", "Workflow")}>{actions}</Group>}
              {documents && <Group label={t("Zugehörige Dateien", "Related files")}>{documents}</Group>}
              {(administration || workflowHistory) && (
                <Group label={t("Verwaltung", "Administration")}>
                  {workflowHistory}
                  {administration}
                </Group>
              )}
            </TabPanel>
          )}
          <TabPanel id="view" className="gaeb-ribbon-panel">
            <Group label={t("Navigation", "Navigation")}>
              {props.navigation}
            </Group>
            <Group label={t("Darstellung", "Display")}>{props.fields}</Group>
          </TabPanel>
        </div>
      </Tabs>
    </header>
  );
}
