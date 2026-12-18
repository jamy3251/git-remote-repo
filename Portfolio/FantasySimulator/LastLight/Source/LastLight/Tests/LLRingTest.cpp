#include "Misc/AutomationTest.h"
#include "Rules/LLRing.h"

#if WITH_DEV_AUTOMATION_TESTS
static const auto RingFlags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::ClientContext | EAutomationTestFlags::EngineFilter;

namespace
{
	/** 기둥을 남김없이 순서대로 세우고, 구역에 닿으면 놀이를 끝냈다고 치는 사람. 기름은 순서대로 켠다. */
	struct FSim
	{
		FLLRing G;
		TArray<int32> JoinedOn[FLLRing::Roads];
		int32 MinOil = 1 << 30, Fallen = 0, Earned = 0;
		void Day(const TArray<int32>& Order, bool bKeepAll)
		{
			for (;;)
			{
				int32 R = -1;
				for (const int32 X : Order) if (!G.IsComplete(X)) { R = X; break; }
				if (R < 0) break;
				if (!G.bShoulder && !G.Cart && !G.Load()) break;
				if (!G.bShoulder) G.Take();
				if (G.NeedsPlay(R, G.Next(R))) G.Meet(R);
				if (!G.Plant(R, true)) break;
				G.Light(R);
			}
			// 다 세운 길부터, 그다음 순서대로 기름이 닿는 데까지 켠다
			for (int32 r = 0; r < FLLRing::Roads; ++r) G.Road[r].bTonight = false;
			for (const int32 X : Order) if (G.IsComplete(X) && !G.Road[X].bJoined) G.Toggle(X);
			for (const int32 X : Order) if (!G.Road[X].bTonight && (bKeepAll || G.IsComplete(X))) G.Toggle(X);
			for (const int32 X : Order) if (!G.Road[X].bTonight) G.Toggle(X);
			for (const int32 R : G.Dusk()) JoinedOn[R].Add(G.Day);
			MinOil = FMath::Min(MinOil, G.Oil);
			if (G.Day < FLLRing::Days) { Fallen += G.Morning().Num(); Earned += G.Income(); }
		}
		void Run(const TArray<int32>& Order) { for (int32 d = 1; d <= FLLRing::Days; ++d) Day(Order, false); }
		int32 Complete() const { int32 C = 0; for (int32 r = 0; r < FLLRing::Roads; ++r) C += G.IsComplete(r); return C; }
		FString Joined() const
		{
			FString S;
			for (int32 r = 0; r < FLLRing::Roads; ++r) S += FString::Printf(TEXT("%s%d "), FLLRing::Key(r), JoinedOn[r].Num() ? JoinedOn[r][0] : 0);
			return S;
		}
	};
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FLLRingOrderTest, "LastLight.Ring.Order", RingFlags)
bool FLLRingOrderTest::RunTest(const FString&)
{
	// 네 길의 순서 24가지를 끝까지 해 본다
	TArray<TArray<int32>> Orders;
	for (int32 a = 0; a < 4; ++a) for (int32 b = 0; b < 4; ++b) for (int32 c = 0; c < 4; ++c)
		if (a != b && b != c && a != c) Orders.Add({a, b, c, 6 - a - b - c});
	TSet<FString> Outcomes, Firsts;
	int32 AllFour = 0, Runs = 0;
	for (const TArray<int32>& Order : Orders)
	{
		FSim S; S.Run(Order); ++Runs;
		TestTrue(TEXT("기름은 음수가 되지 않는다"), S.MinOil >= 0);
		TestTrue(TEXT("첫 길은 이틀째 밤에 이어진다"), S.JoinedOn[Order[0]].Num() && S.JoinedOn[Order[0]][0] == 2);
		AllFour += S.Complete() == 4;
		// 숲(서)을 먼저 잇지 않으면 이레 안에 네 길을 다 못 세운다
		const int32 WAt = Order.IndexOfByKey(FLLRing::W);
		if (WAt >= 2) TestTrue(FString::Printf(TEXT("숲이 늦으면 넷 다는 못 한다 %s"), *S.Joined()), S.Complete() < 4);
		Outcomes.Add(S.Joined());
		UE_LOG(LogTemp, Display, TEXT("RINGSIM %s"), *FString::Printf(TEXT("%s%s%s%s  이어진 날 %s 세운 길 %d 쓰러짐 %d 번 기름 %d 남은 기름 %d"), FLLRing::Key(Order[0]), FLLRing::Key(Order[1]), FLLRing::Key(Order[2]), FLLRing::Key(Order[3]), *S.Joined(), S.Complete(), S.Fallen, S.Earned, S.G.Oil));
	}
	TestEqual(TEXT("순서 24가지"), Runs, 24);
	TestTrue(FString::Printf(TEXT("순서마다 이어지는 날이 다르다 %d"), Outcomes.Num()), Outcomes.Num() >= 12);
	TestTrue(FString::Printf(TEXT("넷 다 세우는 순서도 있다 %d"), AllFour), AllFour > 0 && AllFour < Runs);

	// 숲을 먼저 이으면 기둥이 남는다
	FSim A, B;
	A.Run({FLLRing::W, FLLRing::N, FLLRing::E, FLLRing::S});
	B.Run({FLLRing::N, FLLRing::E, FLLRing::S, FLLRing::W});
	int32 PA = 0, PB = 0;
	for (int32 r = 0; r < FLLRing::Roads; ++r) { PA += A.G.Built(r); PB += B.G.Built(r); }
	TestTrue(FString::Printf(TEXT("숲 먼저 %d > 숲 나중 %d"), PA, PB), PA > PB);
	// 나루를 먼저 이으면 기름이 남는다
	FSim C, D;
	C.Run({FLLRing::S, FLLRing::N, FLLRing::E, FLLRing::W});
	D.Run({FLLRing::N, FLLRing::E, FLLRing::W, FLLRing::S});
	TestTrue(FString::Printf(TEXT("나루 먼저 번 기름 %d > %d"), C.Earned, D.Earned), C.Earned > D.Earned);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FLLRingNightTest, "LastLight.Ring.Night", RingFlags)
bool FLLRingNightTest::RunTest(const FString&)
{
	FLLRing G;
	// 막힌 자리
	G.Load(); G.Take();
	for (int32 i = 0; i < 8; ++i) { TestTrue(TEXT("북쪽 앞 여덟은 그냥 선다"), G.Plant(FLLRing::N, false)); G.Light(FLLRing::N); if (!G.Cart && !G.Load()) break; G.Take(); }
	TestFalse(TEXT("아홉째는 종이 울려야 선다"), G.Plant(FLLRing::N, false));
	TestTrue(TEXT("종이 울리면 선다"), G.Plant(FLLRing::N, true));
	TestEqual(TEXT("불 안 붙인 기둥도 선 것"), G.Built(FLLRing::N), 9);
	TestEqual(TEXT("구간 셋"), G.Cost(FLLRing::N), 3);
	// 쓰러진 기둥을 다시 세워도 순서는 늘지 않는다
	const FString OrderBefore = G.OrderText();
	G.Road[FLLRing::N].State[8] = ELLLamp::Hole;
	if (!G.Cart) G.Load();
	G.Take();
	TestTrue(TEXT("다시 세운다"), G.Plant(FLLRing::N, true));
	TestEqual(TEXT("다시 세운 것은 순서에 안 넣는다"), G.OrderText(), OrderBefore);

	// 해 질 녘: 기름이 모자라면 켜지지 않는다
	TestEqual(TEXT("처음 기름"), G.Oil, FLLRing::StartOil);
	TestTrue(TEXT("북쪽을 켠다"), G.Toggle(FLLRing::N));
	TestEqual(TEXT("주점 둘과 셋"), G.NightCost(), 5);
	G.Dusk();
	TestEqual(TEXT("남은 기름"), G.Oil, 1);
	TestEqual(TEXT("불 안 붙인 것도 켜졌다"), G.Count(FLLRing::N, ELLLamp::Lit), 9);
	G.Morning();
	TestEqual(TEXT("켠 길은 안 무너진다"), G.Built(FLLRing::N), 9);
	TestEqual(TEXT("아침 기름"), G.Oil, 1 + FLLRing::BaseOil);
	G.Road[FLLRing::N].bTonight = false;
	G.Dusk();
	TestEqual(TEXT("끈 길은 꺼진다"), G.Count(FLLRing::N, ELLLamp::Out), 9);
	G.Morning();
	TestEqual(TEXT("꺼진 길은 바깥 하나가 쓰러진다"), G.Built(FLLRing::N), 8);
	TestEqual(TEXT("쓰러진 자리부터 다시"), G.Next(FLLRing::N), 8);
	G.Road[FLLRing::N].bJoined = true;
	G.Dusk(); G.Morning();
	TestEqual(TEXT("종이 밤에도 울리면 안 무너진다"), G.Built(FLLRing::N), 8);

	// 빈것
	FLLRing H; H.Day = 2;
	TestTrue(TEXT("이튿날 밤은 여울"), H.Tonight() == FLLRing::ENight::Hollow0);
	FLLRing::FHollow& Y = *H.HollowTonight();
	TestFalse(TEXT("약해지기 전엔 못 태운다"), H.Burn(Y));
	for (int32 i = 0; i < 3; ++i) H.Strip(Y);
	TestFalse(TEXT("들은 적 없는 말로는 못 부른다"), H.Call(Y, TEXT("peel")));
	H.Hear(TEXT("peel")); H.Hear(TEXT("shoe")); H.Hear(TEXT("gal_knot"));
	TestEqual(TEXT("여울에게 할 말 둘"), H.CallsLeft(Y).Num(), 2);
	TestTrue(TEXT("부른다"), H.Call(Y, TEXT("peel")));
	TestTrue(TEXT("둘째"), H.Call(Y, TEXT("shoe")));
	TestFalse(TEXT("대답을 들은 뒤엔 못 태운다"), H.Burn(Y));
	TestTrue(TEXT("데려온다"), H.Bring(Y));
	TestTrue(TEXT("주점에 누웠다"), H.IsHome(TEXT("yeoul")) && !H.IsUp(TEXT("yeoul")));
	for (int32 i = 0; i < FLLRing::Rest; ++i) H.Morning();
	TestTrue(TEXT("사흘 뒤 일어난다"), H.IsUp(TEXT("yeoul")));
	TestEqual(TEXT("일꾼 하나"), H.Workers(), 1);

	FLLRing B; B.Day = 5;
	B.Load(); B.Take(); B.Plant(FLLRing::S, false);
	FLLRing::FHollow& Gm = *B.HollowTonight();
	TestEqual(TEXT("닷새째 밤은 갈매"), Gm.Who, FString(TEXT("galmae")));
	for (int32 i = 0; i < 3; ++i) B.Strip(Gm);
	const int32 Before = B.Oil;
	TestTrue(TEXT("태운다"), B.Burn(Gm));
	TestEqual(TEXT("혼기름 아홉에서 남쪽 한 구간"), B.Oil, Before + FLLRing::SoulOil - 1);
	TestEqual(TEXT("남쪽이 켜졌다"), B.Count(FLLRing::S, ELLLamp::Lit), 1);
	TestFalse(TEXT("두 번 태울 수 없다"), B.Burn(Gm));

	// 소은
	FLLRing V; V.Day = 3;
	TestTrue(TEXT("종마루를 못 만났으면 문 두드리는 소리"), V.Tonight() == FLLRing::ENight::Knock);
	V.Meet(FLLRing::N);
	TestTrue(TEXT("만났으면 소은"), V.Tonight() == FLLRing::ENight::Soeun);
	V.StartVoices(0);
	const int32 Real = V.Voices[0].bReal ? 0 : 1, Fake = 1 - Real;
	TestTrue(TEXT("가짜는 모른다"), V.Ask(Fake, TEXT("soeun_leek"), false) == FLLRing::EAnswer::Fake);
	TestTrue(TEXT("벽보는 안다"), V.Ask(Fake, TEXT("soeun_scarf"), true) == FLLRing::EAnswer::True);
	TestTrue(TEXT("사람은 안다"), V.Ask(Real, TEXT("soeun_bowl"), false) == FLLRing::EAnswer::True);
	TestTrue(TEXT("옆에서 들은 건 따라 한다"), V.Ask(Fake, TEXT("soeun_bowl"), false) == FLLRing::EAnswer::True);
	TestTrue(TEXT("두 번 물으면 짜증"), V.Ask(Real, TEXT("soeun_bowl"), false) == FLLRing::EAnswer::Again);
	TestFalse(TEXT("가짜 손"), V.Hand(Fake));
	TestEqual(TEXT("아직 어둠"), V.Soeun, FString(TEXT("dark")));
	V.Day = 4; V.StartVoices(0);
	TestTrue(TEXT("다음 밤에는 다른 자리"), V.Voices[Real].bReal == false);
	TestTrue(TEXT("샌 말은 남는다"), V.Leaked.Contains(TEXT("soeun_bowl")));
	const int32 R2 = V.Voices[0].bReal ? 0 : 1;
	TestTrue(TEXT("진짜 손"), V.Hand(R2));
	TestTrue(TEXT("소은이 돌아왔다"), V.IsHome(TEXT("soeun")));
	FLLRing A; A.Day = 6;
	TestTrue(TEXT("엿새째까지 못 가면 누리가 혼자"), A.Tonight() == FLLRing::ENight::Alone);
	A.Day = 7;
	TestTrue(TEXT("이레째는 끝"), A.Tonight() == FLLRing::ENight::End);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FLLRingSaveTest, "LastLight.Ring.Save", RingFlags)
bool FLLRingSaveTest::RunTest(const FString&)
{
	FSim S;
	const TArray<int32> Order = {FLLRing::E, FLLRing::S, FLLRing::W, FLLRing::N};
	for (int32 d = 0; d < 3; ++d) S.Day(Order, false);
	FLLRing& G = S.G;
	G.Hollows[0].Fate = ELLFate::Called; G.Returned(TEXT("yeoul"));
	G.Hear(TEXT("peel")); G.Leaked.Add(TEXT("soeun_leek")); G.Seed = 77;
	const FString Text = G.ToString();
	FLLRing L; FString Err;
	TestTrue(TEXT("읽는다 ") + Err, L.FromString(Text, Err));
	TestEqual(TEXT("같은 글"), L.ToString(), Text);
	TestEqual(TEXT("순서"), L.OrderText(), G.OrderText());
	TestTrue(TEXT("순서를 줄여 적는다"), G.OrderText().StartsWith(TEXT("동")));

	FLLRing Keep = L;
	auto Broken = [&](const FString& From, const FString& To)
	{
		FString T = Text; T.ReplaceInline(*From, *To);
		FLLRing X = Keep; FString E;
		const bool bRead = X.FromString(T, E);
		TestFalse(TEXT("틀린 저장을 거부한다: ") + To, bRead);
		TestEqual(TEXT("거부하면 그대로"), X.ToString(), Keep.ToString());
	};
	Broken(TEXT("\"day\":4"), TEXT("\"day\":9"));
	Broken(TEXT("\"soeun\":\"dark\""), TEXT("\"soeun\":\"maybe\""));
	Broken(TEXT("\"fate\":2"), TEXT("\"fate\":0"));
	Broken(TEXT("\"version\":1"), TEXT("\"version\":0"));
	Broken(TEXT("\"lamps\":[0,0"), TEXT("\"lamps\":[0,2"));
	return true;
}
#endif
