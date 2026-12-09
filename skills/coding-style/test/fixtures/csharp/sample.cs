interface contract {}
class Service {
    private string WrongField;
    private string _goodField;
    public async Task Load(int BadParam) {
        var BadLocal = 3;
        // private int NotField;
        return;
    }
    public Task Fetch() => Task.CompletedTask;
    public async Task FetchAsync() { }
}