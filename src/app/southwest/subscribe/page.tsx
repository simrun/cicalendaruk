import SubscribePage from "@/components/SubscribePage";

export default function Page() {
  return (
    <SubscribePage
      name="The South West"
      nameInSentence="the South West"
      regionPath="/southwest"
      calendarName="CI Calendar South West"
      icsHttpsUrl="https://cicalendar.uk/subscribe.ics?southwest=all"
    />
  );
}
