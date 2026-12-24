import SubscribePage from "@/components/SubscribePage";

export default function Page() {
  return (
    <SubscribePage
      name="Devon"
      regionPath="/devon"
      calendarName="CI Calendar Devon"
      icsHttpsUrl="https://cicalendar.uk/subscribe.ics?devon=all"
    />
  );
}
