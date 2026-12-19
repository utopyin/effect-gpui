import { Context } from "effect";

export class Greeting extends Context.Service<Greeting, string>()("test/Greeting") {}
