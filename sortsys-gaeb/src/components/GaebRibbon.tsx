import { useState, useRef, useEffect, type ReactNode } from "react";
import {
  DialogTrigger,
  Dialog,
  Button as Trigger,
  Popover,
  Tabs,
  TabList,
  Tab,
  TabPanel,
} from "react-aria-components";
import ChevronUp from "@carbon/icons-react/es/ChevronUp";
import ChevronDown from "@carbon/icons-react/es/ChevronDown";
import { EditorIconButton } from "./EditorIconButton";
import { text, type GaebLocale } from "../messages";

export type GaebWorkflowTools = {
  actions?: ReactNode;
  additional?: ReactNode;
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

function Bundle({ label, children }: { label: string; children: ReactNode }) {
  return (
    <DialogTrigger>
      <Trigger className="gaeb-bundle" aria-label={label}>
        {label} <ChevronDown size={14} aria-hidden />
      </Trigger>
      <Popover className="gaeb-popover" placement="bottom start">
        <Dialog aria-label={label} className="gaeb-bundle-content">
          {children}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

export function GaebRibbon(props: {
  locale: GaebLocale;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  output: ReactNode;
  contextText: boolean;
  extraItems: ReactNode;
  tools: ReactNode;
  toolLabel: string;
  numbering: ReactNode;
  viewModes: ReactNode;
  details: ReactNode;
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
  schemaStatus: ReactNode;
  quick: ReactNode;
  presence: ReactNode;
}) {
  const [selected, setSelected] = useState<string>("home");
  const root = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(1200);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setWidth(entry.contentRect.width),
    );
    if (root.current) observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  const compact = width < (props.measurementMode ? 1360 : 1050);
  const small = width < 820;
  const collapsed = props.collapsed;
  const setCollapsed = props.onCollapsedChange;
  const {
    actions,
    additional,
    documents,
    administration,
    history: workflowHistory,
  } = props.workflow ?? {};
  const hasWorkflow = !!(actions || additional || documents || administration);
  const activeTab =
    (selected === "workflow" && !hasWorkflow) ||
    (selected === "insert" && !props.canEdit)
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
    <header
      ref={root}
      className="gaeb-toolbar gaeb-office-ribbon"
      data-compact={compact || undefined}
    >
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
          <div className="gaeb-header-status">
            {documents && !small && (
              <Bundle label={t("Verknüpfungen", "Linked files")}>
                {documents}
              </Bundle>
            )}
            {props.schemaStatus}
          </div>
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
            <Group label={t("Dokument", "Document")}>{props.output}</Group>
            {props.attachments && (
              <Group label={t("Anlagen", "Attachments")}>
                {props.attachments}
              </Group>
            )}
          </TabPanel>
          <TabPanel id="home" className="gaeb-ribbon-panel" data-ribbon-home>
            {(props.derivation ||
              actions ||
              additional ||
              (workflowHistory && !hasWorkflow)) && (
              <Group label={t("Vorgang", "Workflow")}>
                {props.derivation}
                {actions}
                {additional}
                {!hasWorkflow && workflowHistory}
              </Group>
            )}
            {props.outputFirst && (
              <Group label={t("Ausgabe", "Output")}>{props.output}</Group>
            )}
            {props.measurementMode && props.takeoff && (
              <Group label={t("Aufmaß", "Measurement")}>
                {width < 1180 ? (
                  <Bundle label={t("Maßansätze", "Measurements")}>
                    {props.takeoff}
                  </Bundle>
                ) : (
                  props.takeoff
                )}
              </Group>
            )}
            {!props.measurementMode && props.canEditHierarchy && (
              <Group label={t("Positionen", "Items")}>
                {props.position}
                {!small && props.section}
                {!compact && props.extraItems}
              </Group>
            )}
            {!props.measurementMode && props.contextText && props.canEdit && (
              <Group label={t("Text", "Text")}>
                {props.formatting}
                {props.paragraph}
              </Group>
            )}
            {!props.measurementMode && props.takeoff && props.canEdit && (
              <Group label={t("Kalkulation", "Costing")}>
                <div className="gaeb-stack">{props.takeoff}</div>
              </Group>
            )}
            <Group label={props.toolLabel}>{props.tools}</Group>
            <Group label={t("Ansicht", "View")}>
              {!small && props.navigation}
              {props.viewModes}
            </Group>
            {!props.outputFirst && (
              <Group label={t("Ausgabe", "Output")}>
                {compact ? (
                  <Bundle label={t("Ausgabe", "Output")}>{props.output}</Bundle>
                ) : (
                  props.output
                )}
              </Group>
            )}
            {props.planned && (
              <Group label={t("Ausblick", "Outlook")}>{props.planned}</Group>
            )}
          </TabPanel>
          {props.canEdit && (
            <TabPanel id="insert" className="gaeb-ribbon-panel">
              {!props.measurementMode && (
                <>
                  {props.canEditHierarchy && (
                    <Group label={t("Gliederung", "Outline")}>
                      {props.position}
                      {props.section}
                      {props.extraItems}
                      {props.numbering}
                      {props.deleteSelection}
                    </Group>
                  )}
                  <Group label={t("Text", "Text")}>
                    {props.formatting}
                    {props.paragraph}
                  </Group>
                </>
              )}
              {props.takeoff && (
                <Group label={t("Aufmaß", "Measurement")}>
                  {props.takeoff}
                </Group>
              )}
            </TabPanel>
          )}
          {hasWorkflow && (
            <TabPanel id="workflow" className="gaeb-ribbon-panel">
              {(actions || additional) && (
                <Group label={t("Vorgang", "Workflow")}>
                  {actions}
                  {additional}
                </Group>
              )}
              {documents && (
                <Group label={t("Zugehörige Dateien", "Related files")}>
                  {documents}
                </Group>
              )}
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
              {props.viewModes}
            </Group>
            <Group label={props.toolLabel}>{props.details}</Group>
            <Group label={t("Darstellung", "Display")}>{props.fields}</Group>
          </TabPanel>
        </div>
      </Tabs>
    </header>
  );
}
