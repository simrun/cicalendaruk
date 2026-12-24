import SubscribePage from "@/components/SubscribePage";

export default function Page() {
  return (
    <SubscribePage
      name="Northern England"
      regionPath="/northern"
      calendarName="CI Calendar Northern England"
      icsHttpsUrl="https://cicalendar.uk/subscribe.ics?northern=all"
    />
  );
}
