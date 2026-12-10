import { useState, type ReactNode } from "react";
import { Tabs, TabList, Tab, TabPanel } from "react-aria-components";
import ChevronUp from "@carbon/icons-react/es/ChevronUp";
import ChevronDown from "@carbon/icons-react/es/ChevronDown";
import { EditorIconButton } from "./EditorIconButton";
import { text, type GaebLocale } from "../messages";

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
  workflow?: ReactNode;
  derivation?: ReactNode;
  history: ReactNode;
  formatting: ReactNode;
  position: ReactNode;
  section: ReactNode;
  paragraph: ReactNode;
  takeoff?: ReactNode;
  measurementMode?: boolean;
  attachments?: ReactNode;
  navigation: ReactNode;
  fields: ReactNode;
  quick: ReactNode;
  presence: ReactNode;
}) {
  const [selected, setSelected] = useState<string>("home");
  const collapsed = props.collapsed;
  const setCollapsed = props.onCollapsedChange;
  const activeTab = selected === "workflow" && !props.workflow ? "home" : selected;
  const t = (de: string, en: string) => text(props.locale, de, en);
  const tabs = [
    ["file", t("Datei", "File")],
    ["home", t("Start", "Home")],
    ["insert", t("Einfügen", "Insert")],
    ["view", t("Ansicht", "View")],
    ...(props.workflow ? [["workflow", t("Vorgang", "Workflow")]] : []),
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
            <Group label={t("Dokument", "Document")}>{props.file}</Group>
            {props.attachments && (
              <Group label={t("Anlagen", "Attachments")}>
                {props.attachments}
              </Group>
            )}
          </TabPanel>
          <TabPanel id="home" className="gaeb-ribbon-panel">
            {props.measurementMode && props.takeoff && (
              <Group label={t("Aufmaß", "Measurement")}>{props.takeoff}</Group>
            )}
            {!props.measurementMode && (
              <>
                <Group label={t("Schrift", "Font")}>{props.formatting}</Group>
                <Group label={t("Absatz", "Paragraph")}>
                  {props.paragraph}
                </Group>
                <Group label={t("Positionen", "Items")}>
                  {props.position}
                  {props.navigation}
                </Group>
                {props.takeoff && (
                  <Group label={t("Aufmaß", "Measurement")}>
                    {props.takeoff}
                  </Group>
                )}
              </>
            )}
            {props.derivation && (
              <Group label={t("Folgedokumente", "Follow-on documents")}>{props.derivation}</Group>
            )}
          </TabPanel>
          <TabPanel id="insert" className="gaeb-ribbon-panel">
            {!props.measurementMode && (
              <>
                <Group label={t("Gliederung", "Outline")}>
                  {props.position}
                  {props.section}
                </Group>
                <Group label={t("Text", "Text")}>{props.paragraph}</Group>
              </>
            )}
            {props.takeoff && (
              <Group label={t("Aufmaß", "Measurement")}>{props.takeoff}</Group>
            )}
          </TabPanel>
          {props.workflow && (
            <TabPanel id="workflow" className="gaeb-ribbon-panel">
              <Group label={t("Vorgangsaktionen", "Workflow actions")}>
                {props.workflow}
              </Group>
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
